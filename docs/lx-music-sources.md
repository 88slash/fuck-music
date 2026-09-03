# 洛雪音乐（LX Music）音源接入与维护指南

本文档为本项目（`fuck-music`）集成与维护第三方洛雪音乐自定义音源的完整指南。包含当前最新可用音源列表、协议运行机制、在本项目中的接入方式以及失效排查方法。

---

## 一、可用音源清单

音源具有时效性。建议在系统中同时配置 **2~3 个不同作者的音源**（例如主用六音或 Huibq，备用 ikun / 聚合 API），以便在一个源失效时系统能够自动降级与轮换。

### 1. 国内直连加速链接（推荐，免代理）

基于公共 CDN / GitHub 代理加速，适合国内网络直接请求与在线导入：

| 音源名称 | 特点与支持平台 | 在线导入直链 |
| :--- | :--- | :--- |
| **六音音源 (SixYin)** | 老牌主流音源，音质全（网易/酷我/酷狗/QQ） | `https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/sixyin/latest.js` |
| **Huibq 音源** | 维护活跃，覆盖五大主流平台，稳定性好 | `https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/huibq/latest.js` |
| **ikun 音源** | 多音质解析（含高码率），解析速度快 | `https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/ikun/latest.js` |
| **聚合 API (JuheApi)** | 聚合接口，自动故障转移 | `https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/juhe/latest.js` |
| **小花音源 (Flower)** | 备用解析源 | `https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/flower/latest.js` |
| **野草音源 (Grass)** | 备用解析源 | `https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/grass/latest.js` |
| **LX 社区源** | 基础备用源 | `https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/lx/latest.js` |

> [!TIP]
> **加速代理失效时更换：**  
> 若上方 `https://ghproxy.net/` 节点受限，可将链接前缀替换为：
> - `https://ghproxy.cn/`
> - `https://gh.api.99988866.xyz/`
> - `https://ghp.ci/`
> - `https://github.moeyy.xyz/`

### 2. GitHub 原始直链（适合可访问 GitHub 的环境）

- **SixYin**: `https://raw.githubusercontent.com/pdone/lx-music-source/main/sixyin/latest.js`
- **Huibq**: `https://raw.githubusercontent.com/pdone/lx-music-source/main/huibq/latest.js`
- **ikun**: `https://raw.githubusercontent.com/pdone/lx-music-source/main/ikun/latest.js`
- **JuheApi**: `https://raw.githubusercontent.com/pdone/lx-music-source/main/juhe/latest.js`

---

## 二、洛雪音源协议与运行机制

洛雪音源本质上是一段符合 `globalThis.lx` 规范的 JavaScript 脚本。它工作在一个受控的事件驱动模型中：

### 1. 核心运行环境与事件
脚本执行时，宿主环境（Host）会向沙箱提供 `globalThis.lx` 对象：
- **`EVENT_NAMES`**: 定义核心事件常量：
  - `inited`: 脚本初始化完成事件。脚本通过 `send(EVENT_NAMES.inited, { status: true, sources: { ... } })` 宣告支持的平台与音质。
  - `request`: 音频解析请求事件。宿主通过触发该事件请求歌曲的播放地址。
- **`on(event, handler)`**: 脚本注册监听器。`handler` 返回一个 `Promise<string | { url: string, headers?: Record<string, string> }>`。
- **`send(event, data)`**: 脚本向宿主发送状态或通知。
- **`request(url, options, callback)`**: 类似 Node/浏览器非跨域 HTTP 请求函数，允许脚本请求第三方 API。

### 2. 平台与音质映射

| 平台全称 | 洛雪平台代号 (`source`) | fuck-music 平台代号 (`PlatformId`) |
| :--- | :--- | :--- |
| 酷我音乐 | `kw` | `kuwo` |
| 酷狗音乐 | `kg` | `kugou` |
| QQ 音乐 | `tx` | `qq` |
| 网易云音乐 | `wy` | `netease` |
| 咪咕音乐 | `mg` | `migu` |
| 哔哩哔哩 | `bi` / `bili` | `bilibili` |

**音质档位映射**：
- `128k` 对应标准音质（128kbps MP3）
- `320k` 对应高品质（320kbps MP3）
- `flac` 对应无损音质（16bit FLAC）
- `flac24bit` / `hires` 对应 Hi-Res 高解析无损

### 3. 数据载荷格式
当系统需要解析音频时，向脚本发送的请求载荷结构如下：
```typescript
{
  action: 'musicUrl',
  source: 'wy', // 平台代号
  info: {
    type: '320k', // 请求音质
    musicInfo: {
      id: '186016',
      songmid: '0039MnYb0qxYAc',
      name: '晴天',
      singer: '周杰伦',
      albumName: '叶惠美',
      interval: 269, // 秒
      hash: '...' // 酷狗等平台特征哈希
    }
  }
}
```

---

## 三、在 fuck-music 中的接入方式

本项目已原生支持洛雪音源沙箱，无需手动修改脚本即可无缝运行。

### 方式一：Web 界面一键在线导入（最简便）
1. 启动项目并打开设置页（http://127.0.0.1:5178/#/settings）。
2. 在 **「音源插件」** 模块，点击 **「在线导入」**。
3. 粘贴上述推荐的音源直链（例如六音或 Huibq 的加速链接），点击 **「导入」**。
4. 系统会自动拉取脚本、提取脚本元数据并注册为插件。点击 **「测试」** 验证连通性。

### 方式二：手动添加脚本内容
1. 在设置页点击 **「添加插件」**。
2. 类型选择 **「脚本」**。
3. 将下载的 `.js` 脚本源码完整粘贴到脚本框中，保存即可。

### 方式三：接口直接调用（自动化部署）
通过 REST API 导入：
```bash
curl -X POST http://127.0.0.1:5178/api/plugins/import-url \
  -H "Content-Type: application/json" \
  -d '{"url": "https://ghproxy.net/raw.githubusercontent.com/pdone/lx-music-source/main/sixyin/latest.js"}'
```

---

## 四、音源日常维护与失效排查

### 1. 如何判断音源已失效？
- **设置页状态检测**：在「音源插件」列表中点击对应的「测试」按钮，如果提示“返回里没有可用的音频地址”或“请求超时”，说明该音源已被平台风控或服务器下线。
- **搜索诊断**：在单曲搜索结果中点击行尾的「诊断」图标，若插件解析步骤全部返回 `null`，表明所有已启用的音源均未命中。

### 2. 故障处理步骤
1. **优先切换备用源**：启用列表中其他健康的音源（如从六音切换为 Huibq 或 ikun）。
2. **更新音源版本**：进入音源发布的 GitHub 仓库（如 [pdone/lx-music-source](https://github.com/pdone/lx-music-source)）查看是否有针对各平台防盗链的最新提交。
3. **更换代理前缀**：如果因网络原因无法在线更新，将加速域名替换为前文列出的备用镜像。
4. **配合 Cookie**：部分歌曲即使第三方源也无法直接免鉴权解析，在「设置 -> 凭据」中填入网易云或 QQ 音乐的 Cookie，能大幅提高获取完整高品质歌曲的成功率。
