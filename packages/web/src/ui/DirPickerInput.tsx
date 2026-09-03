import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { Button, Chip, IconButton, Input, Modal, useToast } from './base.tsx';
import { IconFolder, IconChevron, IconClose } from './icons.tsx';

interface DirPickerInputProps {
  value: string;
  onChange: (nextPath: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  onSelectCallback?: (selectedPath: string) => void;
}

export function DirPickerInput({
  value,
  onChange,
  placeholder = '选择或输入目录路径...',
  ariaLabel = '目录路径',
  className,
  onSelectCallback,
}: DirPickerInputProps): React.ReactElement {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [commonDirs, setCommonDirs] = useState<{ label: string; path: string }[]>([]);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browseCurrent, setBrowseCurrent] = useState('');
  const [browseParent, setBrowseParent] = useState<string | undefined>();
  const [browseDirs, setBrowseDirs] = useState<string[]>([]);
  const [browsing, setBrowsing] = useState(false);

  // 加载常用目录推荐
  useEffect(() => {
    let active = true;
    void api
      .commonDirs()
      .then((res) => {
        if (active) setCommonDirs(res.dirs || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  // 调用系统原生对话框选择目录（macOS 弹出 Finder 窗口）
  const handleNativeChoose = async (): Promise<void> => {
    setLoading(true);
    try {
      const res = await api.chooseDir();
      if (!res.cancelled && res.path) {
        onChange(res.path);
        toast.ok('已选择目录', res.path);
        onSelectCallback?.(res.path);
      }
    } catch (err: unknown) {
      const e = err instanceof ApiError ? err : null;
      // 如果唤起系统原生弹窗失败，自动打开内置网页目录浏览器
      toast.warn(e?.message ?? '无法唤起系统选择框，已打开内置目录浏览');
      openBrowser(value || undefined);
    } finally {
      setLoading(false);
    }
  };

  // 内置目录树浏览
  const openBrowser = (target?: string): void => {
    setBrowserOpen(true);
    void loadDir(target);
  };

  const loadDir = async (target?: string): Promise<void> => {
    setBrowsing(true);
    try {
      const res = await api.browseDir(target);
      setBrowseCurrent(res.current);
      setBrowseParent(res.parent);
      setBrowseDirs(res.dirs);
    } catch (err: unknown) {
      const e = err instanceof ApiError ? err : null;
      toast.error(e?.message ?? '读取目录失败');
    } finally {
      setBrowsing(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Input
            value={value}
            onChange={(e) => onChange(e.target.value)}
            leading={<IconFolder size={15} />}
            placeholder={placeholder}
            aria-label={ariaLabel}
            className={className}
          />
        </div>
        <Button
          type="button"
          size="md"
          variant="secondary"
          loading={loading}
          icon={<IconFolder size={14} />}
          onClick={() => void handleNativeChoose()}
          title="点击调用系统文件选择器"
          className="shrink-0"
        >
          点击选择
        </Button>
      </div>

      {/* 常用目录快速切换 */}
      {commonDirs.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <span className="text-faint select-none text-[11px]">快捷选择:</span>
          {commonDirs.map((item) => {
            const isCurrent = value.trim() === item.path.trim();
            return (
              <Chip
                key={item.label}
                active={isCurrent}
                onClick={() => {
                  onChange(item.path);
                  toast.ok(`已切换至「${item.label}」`, item.path);
                  onSelectCallback?.(item.path);
                }}
                className="text-[11px]"
              >
                {item.label}
              </Chip>
            );
          })}
        </div>
      ) : null}

      {/* 备用内置目录浏览器模态框 */}
      {browserOpen ? (
        <Modal
          title="选择文件夹"
          onClose={() => setBrowserOpen(false)}
          footer={
            <div className="flex w-full items-center justify-between">
              <span className="text-faint truncate-1 max-w-[320px] text-[11.5px] font-mono">
                {browseCurrent}
              </span>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="sm" onClick={() => setBrowserOpen(false)}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    onChange(browseCurrent);
                    setBrowserOpen(false);
                    toast.ok('已选择目录', browseCurrent);
                    onSelectCallback?.(browseCurrent);
                  }}
                >
                  确定选择当前目录
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between rounded-[10px] bg-[var(--surface)] px-3 py-2 text-[12px] font-mono">
              <span className="truncate-1">{browseCurrent}</span>
              {browseParent ? (
                <Button size="sm" variant="ghost" onClick={() => void loadDir(browseParent)}>
                  返回上一层
                </Button>
              ) : null}
            </div>

            <div className="max-h-[300px] min-h-[160px] space-y-1 overflow-y-auto rounded-[12px] border p-2 hairline">
              {browsing ? (
                <div className="text-faint py-8 text-center text-[12px]">正在读取目录...</div>
              ) : browseDirs.length === 0 ? (
                <div className="text-faint py-8 text-center text-[12px]">此目录下没有子文件夹</div>
              ) : (
                browseDirs.map((dirName) => {
                  const full = browseCurrent === '/' ? `/${dirName}` : `${browseCurrent}/${dirName}`;
                  return (
                    <button
                      key={dirName}
                      type="button"
                      onClick={() => void loadDir(full)}
                      className="glass-row flex w-full items-center justify-between rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] hover:bg-[var(--surface-hover)]"
                    >
                      <div className="flex items-center gap-2">
                        <IconFolder size={14} className="text-dim" />
                        <span className="truncate-1 font-medium">{dirName}</span>
                      </div>
                      <IconChevron size={13} className="text-faint -rotate-90" />
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
