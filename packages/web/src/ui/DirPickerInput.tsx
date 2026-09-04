import { useRef, useState } from 'react';
import { Button, Input, useToast } from './base.tsx';
import { IconFolder } from './icons.tsx';

interface DirPickerInputProps {
  value: string;
  onChange: (nextPath: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  onSelectCallback?: (selectedPath: string) => void;
  onFilesSelected?: (files: File[], dirName: string) => void;
  onHandleSelected?: (handle: FileSystemDirectoryHandle) => void;
  mode?: 'read' | 'readwrite';
}

export function DirPickerInput({
  value,
  onChange,
  placeholder = '选择或输入目录路径...',
  ariaLabel = '目录路径',
  className,
  onSelectCallback,
  onFilesSelected,
  onHandleSelected,
  mode = 'read',
}: DirPickerInputProps): React.ReactElement {
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  /**
   * 浏览器原生文件夹选择：
   * 1. 优先使用现代 File System Access API (showDirectoryPicker) 调起系统文件夹选择器
   * 2. 降级使用 HTML5 input[webkitdirectory] 调起系统文件夹选择器
   */
  const handleBrowserChoose = async (): Promise<void> => {
    // 方案 1: 现代 Chromium 浏览器 (Chrome / Edge / Opera) 原生 showDirectoryPicker
    if (typeof window !== 'undefined' && 'showDirectoryPicker' in window) {
      try {
        setLoading(true);
        const dirHandle = await (window as any).showDirectoryPicker({ mode });
        const dirName = dirHandle.name;
        onChange(dirName);
        onHandleSelected?.(dirHandle);
        toast.ok('已选择本地文件夹', dirName);
        onSelectCallback?.(dirName);

        if (onFilesSelected) {
          const files: File[] = [];
          for await (const entry of dirHandle.values()) {
            if (entry.kind === 'file') {
              const file = await entry.getFile();
              files.push(file);
            }
          }
          onFilesSelected(files, dirName);
        }
        return;
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          return; // 用户主动取消选择
        }
        // 若受权限或其他限制，降级进入 input 方案
      } finally {
        setLoading(false);
      }
    }

    // 方案 2: 标准 input[webkitdirectory] 文件夹选择
    if (inputRef.current) {
      inputRef.current.value = '';
      inputRef.current.click();
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    const files = Array.from(fileList);
    const first = files[0];
    const rel = first?.webkitRelativePath || '';
    const dirName = rel.split('/')[0] || first?.name || '已选本地文件夹';

    onChange(dirName);
    toast.ok('已选择本地文件夹', `${dirName}（共 ${files.length} 个文件）`);
    onSelectCallback?.(dirName);

    if (onFilesSelected) {
      onFilesSelected(files, dirName);
    }
  };

  return (
    <div className="space-y-2">
      {/* 隐藏的文件夹选择 input */}
      <input
        ref={inputRef}
        type="file"
        // @ts-expect-error webkitdirectory 是标准非标准混合属性
        webkitdirectory="true"
        directory="true"
        multiple
        className="hidden"
        onChange={handleInputChange}
      />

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
          loading={loading}
          icon={<IconFolder size={14} />}
          onClick={() => void handleBrowserChoose()}
          title="点击调用浏览器原生文件夹选择器"
          className="shrink-0"
        >
          点击选择
        </Button>
      </div>
    </div>
  );
}
