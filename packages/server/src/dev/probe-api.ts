/**
 * 端到端联调脚本：直接打本地 HTTP 接口，覆盖 搜索 → 导入 → 下载 → 转码 全链路。
 * 用法：先起服务（npm run dev:server），再跑 npx tsx packages/server/src/dev/probe-api.ts
 */

const BASE = process.env.FM_BASE ?? 'http://127.0.0.1:5178';

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; hint?: string };
}

async function call<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json()) as ApiEnvelope<T>;
  if (!json.ok) {
    throw new Error(`${json.error?.code}: ${json.error?.message}${json.error?.hint ? ` | ${json.error.hint}` : ''}`);
  }
  return json.data as T;
}

function line(label: string, value: unknown): void {
  console.log(`  ${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

async function step(name: string, fn: () => Promise<void>): Promise<boolean> {
  console.log(`\n▸ ${name}`);
  try {
    await fn();
    return true;
  } catch (err) {
    console.log(`  ✗ ${(err as Error).message}`);
    return false;
  }
}

interface Track {
  id: string;
  platform: string;
  title: string;
  artists: string[];
  durationMs?: number;
  vip?: boolean;
  unavailable?: boolean;
  extra?: Record<string, unknown>;
}

interface TaskItem {
  id: string;
  status: string;
  label: string;
  progress: number;
  message?: string;
  error?: string;
  outputPath?: string;
  usedSource?: { quality: string; format: string; resolvedBy: string; matchedFrom?: { platform: string } };
}

async function waitForBatch(batchId: string, timeoutMs = 180_000): Promise<TaskItem[]> {
  const started = Date.now();
  for (;;) {
    const res = await call<{ tasks: TaskItem[] }>('GET', `/api/tasks?batchId=${batchId}`);
    const done = res.tasks.every((t) =>
      ['done', 'failed', 'canceled', 'skipped'].includes(t.status),
    );
    if (done) return res.tasks;
    if (Date.now() - started > timeoutMs) {
      console.log('  ! 等超时了，返回当前状态');
      return res.tasks;
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
}

async function main(): Promise<void> {
  const results: Record<string, boolean> = {};

  /* ---------------- 文本解析 ---------------- */
  results['文本解析'] = await step('文本解析（多种格式混排）', async () => {
    const cases = [
      '周杰伦 - 晴天',
      '1. 五月天 - 倔强',
      '《告白气球》- 周杰伦',
      "Don't Stop Me Now - Queen",
      '# 这是注释',
      '分享周杰伦的单曲《稻香》: http://music.163.com/song/185811',
    ].join('\n');

    const res = await call<{ playlist: { tracks: Track[] }; skipped: string[] }>(
      'POST',
      '/api/import/text',
      { text: cases, save: false },
    );
    for (const t of res.playlist.tracks) {
      console.log(`  ✓ 「${t.title}」← ${t.artists.join('/')}  (${String(t.extra?.['parseReason'])})`);
    }
    line('跳过', res.skipped);
  });

  results['TSV 解析'] = await step('TSV / CSV 解析', async () => {
    const tsv = await call<{ playlist: { tracks: Track[] } }>('POST', '/api/import/text', {
      text: '林俊杰\t不为谁而作的歌\t新地球\n陈奕迅\t浮夸\tU-87',
      save: false,
    });
    for (const t of tsv.playlist.tracks) {
      console.log(`  ✓ TSV 「${t.title}」← ${t.artists.join('/')}`);
    }

    const csv = await call<{ playlist: { tracks: (Track & { album?: string })[] } }>(
      'POST',
      '/api/import/text',
      {
        text: '歌名,歌手,专辑\n晴天,周杰伦,叶惠美\n"Hello, Goodbye",The Beatles,Magical Mystery Tour',
        save: false,
      },
    );
    for (const t of csv.playlist.tracks) {
      console.log(`  ✓ CSV 「${t.title}」← ${t.artists.join('/')} / ${t.album ?? '-'}`);
    }
  });

  /* ---------------- 搜索 ---------------- */
  // 下载测试要挑一首「实际能拿到完整音频」的歌。
  // 大牌歌手的热门曲目在各平台基本都是会员专属，免登录只有试听片段，
  // 拿它测下载只能验证到失败路径。所以这里专门找非 VIP 的曲目。
  let sample: Track | undefined;
  let vipSample: Track | undefined;

  results['搜索'] = await step('搜索（网易云，实测免登录可下完整版）', async () => {
    const res = await call<{ total: number; tracks: Track[] }>(
      'GET',
      `/api/search?keyword=${encodeURIComponent('晴天')}&platform=netease&type=track&pageSize=20`,
    );
    line('命中总数', res.total);
    res.tracks.slice(0, 3).forEach((t) => console.log(`  ✓ ${t.artists.join('/')} - ${t.title}${t.vip ? ' [VIP]' : ''}`));

    sample = res.tracks.find((t) => !t.vip && !t.unavailable && (t.durationMs ?? 0) > 60_000);
    vipSample = res.tracks.find((t) => t.vip);
    line('选为下载样本', sample ? `${sample.artists.join('/')} - ${sample.title}` : '没找到非 VIP 曲目');
  });

  /* ---------------- 音源解析预览 ---------------- */
  results['音源解析'] = await step('音源解析预览', async () => {
    if (!sample) throw new Error('上一步没拿到样本歌曲');
    const res = await call<{
      found: boolean;
      trail: string[];
      source?: { quality: string; format: string; resolvedBy: string; urlHost: string };
    }>('POST', '/api/resolve/preview', { track: sample, quality: '320k' });

    line('找到音源', res.found);
    if (res.source) {
      line('音质', `${res.source.quality} / ${res.source.format}`);
      line('来源', `${res.source.resolvedBy} @ ${res.source.urlHost}`);
    }
    res.trail.forEach((t) => console.log(`    · ${t}`));
  });

  /* ---------------- 跨平台匹配 ---------------- */
  results['跨平台匹配'] = await step('跨平台匹配（本地文本 → 真实音源）', async () => {
    const local: Track = {
      id: 'probe-local-1',
      platform: 'local',
      title: '晴天',
      artists: ['周杰伦'],
      durationMs: 269_000,
    };
    const res = await call<{ found: boolean; trail: string[]; source?: { matchedFrom?: { platform: string; score: number; title: string } } }>(
      'POST',
      '/api/resolve/preview',
      { track: local, quality: '320k' },
    );
    line('找到音源', res.found);
    if (res.source?.matchedFrom) {
      line('匹配到', `${res.source.matchedFrom.platform}「${res.source.matchedFrom.title}」得分 ${res.source.matchedFrom.score}`);
    }
    res.trail.forEach((t) => console.log(`    · ${t}`));
  });

  /* ---------------- 下载：成功路径 ---------------- */
  let downloadedPath: string | undefined;
  results['下载'] = await step('下载 1 首（真实落盘 + 完整性校验）', async () => {
    if (!sample) throw new Error('没有可用的非 VIP 样本歌曲');
    const res = await call<{ batchId: string; total: number }>('POST', '/api/download', {
      tracks: [sample],
      name: '联调测试',
      quality: '320k',
    });
    line('批次', `${res.batchId}（${res.total} 首）`);

    const tasks = await waitForBatch(res.batchId);
    for (const t of tasks) {
      const mark = t.status === 'done' ? '✓' : t.status === 'skipped' ? '○' : '✗';
      console.log(`  ${mark} [${t.status}] ${t.label}`);
      if (t.message) line('  说明', t.message);
      if (t.error) line('  错误', t.error);
      if (t.usedSource) line('  音源', `${t.usedSource.quality}/${t.usedSource.format} via ${t.usedSource.resolvedBy}`);
      if (t.outputPath) {
        line('  产物', t.outputPath);
        downloadedPath = t.outputPath;
      }
    }
    if (!tasks.some((t) => t.status === 'done' || t.status === 'skipped')) {
      throw new Error('没有任何一首下载成功');
    }
  });

  /* ---------------- 下载：会员专属曲目的失败路径 ---------------- */
  results['试听片段拦截'] = await step('会员专属曲目：应该被拦下并给出可操作的提示', async () => {
    if (!vipSample) {
      console.log('  这次搜索里没有 VIP 曲目，跳过');
      return;
    }
    line('曲目', `${vipSample.artists.join('/')} - ${vipSample.title}`);
    const res = await call<{ batchId: string }>('POST', '/api/download', {
      tracks: [vipSample],
      name: 'VIP 曲目验证',
      quality: '320k',
    });
    const tasks = await waitForBatch(res.batchId);
    for (const t of tasks) {
      console.log(`  [${t.status}] ${t.label}`);
      if (t.error) line('  错误', t.error);
      if (t.message) line('  提示', t.message);
    }
    // 这里「失败」才是正确行为：宁可明确报错，也不要留下一个 12 秒的残缺文件
    const t = tasks[0];
    if (t?.status === 'done') {
      line('结论', '这首能下到完整版（说明平台对它没设限）');
    } else if (t?.status === 'failed') {
      line('结论', '按预期拦下了，并给出了下一步怎么做');
    } else {
      throw new Error(`意外状态：${t?.status}`);
    }
  });

  /* ---------------- 转码 ---------------- */
  results['转码'] = await step('转码到老车 MP3 128k', async () => {
    if (!downloadedPath) throw new Error('上一步没有产出文件');
    const res = await call<{ batchId: string; total: number }>('POST', '/api/convert', {
      files: [downloadedPath],
      profileId: 'car-mp3-128',
      onExisting: 'overwrite',
    });
    line('批次', `${res.batchId}（${res.total} 个）`);

    const tasks = await waitForBatch(res.batchId, 300_000);
    for (const t of tasks) {
      const mark = t.status === 'done' ? '✓' : '✗';
      console.log(`  ${mark} [${t.status}] ${t.label}`);
      if (t.message) line('  说明', t.message);
      if (t.error) line('  错误', t.error);
      if (t.outputPath) line('  产物', t.outputPath);
    }
    if (!tasks.some((t) => t.status === 'done')) throw new Error('转码没有成功');
  });

  /* ---------------- 歌单导入与导出 ---------------- */
  results['歌单导入'] = await step('导入网易云歌单并导出 M3U', async () => {
    const res = await call<{ playlist: { name: string; tracks: Track[] }; localKey: string }>(
      'POST',
      '/api/import',
      { input: 'https://music.163.com/playlist?id=2884035' },
    );
    line('歌单', `${res.playlist.name}（${res.playlist.tracks.length} 首）`);

    const exported = await fetch(
      `${BASE}/api/library/playlists/${encodeURIComponent(res.localKey)}/export?format=m3u`,
    );
    const text = await exported.text();
    line('M3U 行数', text.split('\n').length);
    line('前两行', text.split('\n').slice(0, 2).join(' ⏎ '));
  });

  /* ---------------- 转码预设 ---------------- */
  results['转码预设'] = await step('转码预设列表', async () => {
    const res = await call<{ profiles: { id: string; name: string; summary: string }[] }>(
      'GET',
      '/api/convert/profiles',
    );
    res.profiles.forEach((p) => console.log(`  · ${p.name.padEnd(20)} ${p.summary}`));
  });

  /* ---------------- 汇总 ---------------- */
  console.log('\n══════ 汇总 ══════');
  for (const [name, pass] of Object.entries(results)) {
    console.log(`  ${pass ? '✓' : '✗'} ${name}`);
  }
  const failed = Object.values(results).filter((v) => !v).length;
  console.log(failed ? `\n${failed} 项未通过\n` : '\n全部通过\n');
}

void main();
