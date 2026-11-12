import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { IconAlert, IconCheck, IconClose, IconInfo, IconSpinner } from './icons.tsx';

/** 拼 className，跳过假值 */
export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/* ------------------------------------------------------------------ *
 * 按钮
 *
 * 只有三种：primary（页面上唯一的主动作）、glass（常规）、ghost（低优先）。
 * 变体越少界面越安静，用户也更清楚该点哪个。
 * ------------------------------------------------------------------ */

type ButtonVariant = 'primary' | 'glass' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
}

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: 'h-7 px-3 text-[12px] gap-1.5 rounded-full',
  md: 'h-9 px-4 text-[13px] gap-2 rounded-full',
  lg: 'h-11 px-5 text-[14px] gap-2 rounded-full',
};

export function Button({
  variant = 'glass',
  size = 'md',
  loading = false,
  icon,
  children,
  className,
  disabled,
  ...rest
}: ButtonProps): React.ReactElement {
  const isDisabled = disabled || loading;

  const variantStyle: Record<ButtonVariant, string> = {
    primary: 'text-white border-transparent',
    glass: 'glass hover:[background:var(--glass-bg-hover)]',
    ghost: 'border border-transparent hover:[background:var(--glass-bg)] text-dim hover:[color:var(--text-primary)]',
    danger: 'glass hover:[background:rgb(251_113_133/0.14)] hover:[border-color:rgb(251_113_133/0.35)]',
  };

  return (
    <button
      type="button"
      disabled={isDisabled}
      className={cx(
        /(?:^|\s)(hidden|block|inline-block|flex|inline-flex|grid)(?:\s|$)/.test(className ?? '')
          ? ''
          : 'inline-flex',
        'shrink-0 items-center justify-center font-medium transition-all duration-150 select-none',
        'active:scale-[0.98]',
        SIZE_CLASS[size],
        variantStyle[variant],
        isDisabled && 'pointer-events-none opacity-40',
        className,
      )}
      style={
        variant === 'primary'
          ? { background: 'var(--accent)', boxShadow: 'inset 0 1px 0 rgb(255 255 255 / 0.22)' }
          : variant === 'danger'
            ? { color: 'var(--danger)' }
            : undefined
      }
      {...rest}
    >
      {loading ? <IconSpinner size={size === 'sm' ? 13 : 15} /> : icon}
      {children}
    </button>
  );
}

/** 只有图标的方形按钮 */
export function IconButton({
  label,
  size = 'md',
  variant = 'ghost',
  className,
  children,
  ...rest
}: ButtonProps & { label: string }): React.ReactElement {
  const dim = size === 'sm' ? 'size-7 rounded-full' : size === 'lg' ? 'size-11 rounded-full' : 'size-9 rounded-full';
  return (
    <Button
      variant={variant}
      aria-label={label}
      title={label}
      className={cx(dim, '!px-0', className)}
      {...rest}
    >
      {children}
    </Button>
  );
}

/* ------------------------------------------------------------------ *
 * 输入
 * ------------------------------------------------------------------ */

interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  leading?: ReactNode;
  trailing?: ReactNode;
  sizeVariant?: 'sm' | 'md' | 'lg' | 'xl';
  glow?: boolean;
  /** React 19 允许函数组件直接接收 ref 作为普通 prop，不用 forwardRef */
  ref?: Ref<HTMLInputElement>;
}

export function Input({
  leading,
  trailing,
  sizeVariant = 'md',
  glow = false,
  className,
  ref,
  ...rest
}: FieldProps): React.ReactElement {
  return (
    <label
      className={cx(
        'glass relative flex items-center transition-all duration-200 ease-spring',
        glow ? 'focus-glow' : 'focus-within:[border-color:var(--glass-border-strong)]',
        sizeVariant === 'xl'
          ? 'h-14 sm:h-15 rounded-full px-4 sm:px-6 gap-2.5 sm:gap-3'
          : sizeVariant === 'lg'
            ? 'h-12 sm:h-13 rounded-full px-4 sm:px-5 gap-2.5 sm:gap-3'
            : sizeVariant === 'sm'
              ? 'h-7 rounded-full px-2.5 gap-2'
              : 'h-9 rounded-full px-3.5 sm:px-4 gap-2.5 sm:gap-3',
        className,
      )}
    >
      {glow ? (
        <span className="beam-glow-container pointer-events-none absolute -inset-px rounded-[inherit]" aria-hidden="true">
          <span className="beam-glow-light beam-glow-light-1" />
          <span className="beam-glow-light beam-glow-light-2" />
        </span>
      ) : null}
      {leading ? <span className="text-faint relative z-1 shrink-0">{leading}</span> : null}
      <input
        ref={ref}
        className={cx(
          'relative z-1 min-w-0 flex-1 bg-transparent outline-none',
          'placeholder:[color:var(--text-tertiary)]',
          sizeVariant === 'xl'
            ? 'text-[16.5px]'
            : sizeVariant === 'lg'
              ? 'text-[15px]'
              : sizeVariant === 'sm'
                ? 'text-[12px]'
                : 'text-[13px]',
        )}
        {...rest}
      />
      {trailing ? <span className="relative z-1 shrink-0">{trailing}</span> : null}
    </label>
  );
}

export function Textarea({
  className,
  ...rest
}: TextareaHTMLAttributes<HTMLTextAreaElement>): React.ReactElement {
  return (
    <textarea
      className={cx(
        'glass w-full resize-y rounded-[18px] px-4 py-3 text-[13px] outline-none',
        'placeholder:[color:var(--text-tertiary)] focus:[border-color:var(--glass-border-strong)]',
        'font-mono leading-relaxed',
        className,
      )}
      {...rest}
    />
  );
}

/* ------------------------------------------------------------------ *
 * 开关 / 选择
 * ------------------------------------------------------------------ */

export function Toggle({
  checked,
  onChange,
  label,
  hint,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
  disabled?: boolean;
}): React.ReactElement {
  return (
    <label
      className={cx(
        'flex cursor-pointer items-start justify-between gap-4 py-2',
        disabled && 'pointer-events-none opacity-45',
      )}
    >
      <span className="min-w-0">
        <span className="block text-[13px]">{label}</span>
        {hint ? <span className="text-faint mt-0.5 block text-[11.5px] leading-snug">{hint}</span> : null}
      </span>
      {/*
        尺寸是算好的，别随手改：轨道 34×20 带 1px 边框，内侧可用 32×18；
        滑块 14px，两端各留 2px，所以开启时正好平移到 16px。
        改任一数值都要重算，否则滑块会压在边框上。
      */}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className="relative mt-0.5 box-border h-[20px] w-[34px] shrink-0 overflow-hidden rounded-full border transition-colors duration-200"
        style={{
          background: checked ? 'var(--accent)' : 'var(--glass-bg)',
          borderColor: checked ? 'transparent' : 'var(--glass-border)',
        }}
      >
        <span
          className="absolute top-[2px] left-0 size-[14px] rounded-full bg-white transition-transform duration-200"
          style={{
            transform: checked ? 'translateX(16px)' : 'translateX(2px)',
            boxShadow: '0 1px 2px rgb(0 0 0 / 0.25)',
          }}
        />
      </button>
    </label>
  );
}

export function Select<T extends string>({
  value,
  onChange,
  options,
  className,
  ariaLabel,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  className?: string;
  ariaLabel?: string;
}): React.ReactElement {
  return (
    <div className={cx('glass relative h-9 rounded-full', className)}>
      <select
        value={value}
        aria-label={ariaLabel}
        onChange={(e) => onChange(e.target.value as T)}
        className="h-full w-full cursor-pointer appearance-none bg-transparent pr-8 pl-4 text-[13px] outline-none"
      >
        {options.map((o) => (
          // 原生 option 无法用 CSS 变量着色，显式给底色否则深色模式下是白底白字
          <option key={o.value} value={o.value} style={{ background: '#15151c', color: '#f4f4f6' }}>
            {o.label}
          </option>
        ))}
      </select>
      <span className="text-faint pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-[10px]">
        ▾
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Chip：平台切换、类型切换都用它
 * ------------------------------------------------------------------ */

export function Chip({
  active,
  onClick,
  children,
  accent,
  title,
  disabled,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  /** 激活时的主色，通常是平台色 */
  accent?: string;
  title?: string;
  disabled?: boolean;
}): React.ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      disabled={disabled}
      className={cx(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium',
        'transition-all duration-200 ease-spring hover:-translate-y-0.5 active:scale-95 cursor-pointer select-none',
        disabled && 'pointer-events-none opacity-35',
      )}
      style={
        active
          ? {
              background: accent ? `color-mix(in srgb, ${accent} 20%, transparent)` : 'var(--accent-soft)',
              borderColor: accent ? `color-mix(in srgb, ${accent} 50%, transparent)` : 'var(--accent)',
              color: accent ? `color-mix(in srgb, ${accent} 75%, white)` : 'var(--accent)',
              boxShadow: accent ? `0 2px 10px -2px color-mix(in srgb, ${accent} 35%, transparent)` : '0 2px 10px -2px var(--accent-soft)',
            }
          : { background: 'transparent', borderColor: 'var(--glass-border)', color: 'var(--text-secondary)' }
      }
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ *
 * 卡片与分区
 * ------------------------------------------------------------------ */

export function Card({
  children,
  className,
  padded = true,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
}): React.ReactElement {
  return (
    <div className={cx('glass rounded-[var(--radius-glass)]', padded && 'p-4', className)}>{children}</div>
  );
}

export function SectionTitle({
  children,
  hint,
  action,
}: {
  children: ReactNode;
  hint?: string;
  action?: ReactNode;
}): React.ReactElement {
  return (
    <div className="mb-3 flex flex-wrap items-start justify-between gap-x-3 gap-y-2.5">
      <div className="min-w-[160px] flex-1">
        <h2 className="text-[13px] font-semibold tracking-wide">{children}</h2>
        {hint ? <p className="text-faint mt-0.5 text-[11.5px] leading-snug">{hint}</p> : null}
      </div>
      {action ? <div className="max-w-full shrink-0">{action}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 空状态与加载
 * ------------------------------------------------------------------ */

export function Empty({
  icon,
  title,
  hint,
  action,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}): React.ReactElement {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      {icon ? <div className="text-faint opacity-50">{icon}</div> : null}
      <div className="text-[14px] font-medium">{title}</div>
      {hint ? <p className="text-faint max-w-md text-[12.5px] leading-relaxed">{hint}</p> : null}
      {action}
    </div>
  );
}

export function Loading({ label = '加载中' }: { label?: string }): React.ReactElement {
  return (
    <div className="text-faint flex items-center justify-center gap-2 py-14 text-[13px]">
      <IconSpinner size={16} />
      {label}
    </div>
  );
}

/** 用于列表加载中的骨架行 */
export function SkeletonRows({ rows = 6 }: { rows?: number }): React.ReactElement {
  return (
    <div className="space-y-1.5 py-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-11 animate-pulse rounded-[11px]"
          style={{ background: 'var(--glass-bg)', animationDelay: `${i * 60}ms` }}
        />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * 错误提示条
 * ------------------------------------------------------------------ */

export function ErrorNote({
  error,
  onRetry,
  onDismiss,
}: {
  error: { message: string; hint?: string; code?: string };
  onRetry?: () => void;
  onDismiss?: () => void;
}): React.ReactElement {
  return (
    <div
      className="flex items-start gap-3 rounded-[13px] border px-3.5 py-3"
      style={{ background: 'rgb(251 113 133 / 0.08)', borderColor: 'rgb(251 113 133 / 0.24)' }}
    >
      <span className="mt-0.5 shrink-0" style={{ color: 'var(--danger)' }}>
        <IconAlert size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-[13px]">{error.message}</div>
        {/* hint 是后端专门写的「下一步怎么做」，比错误本身更有用，所以一定展示 */}
        {error.hint ? (
          <div className="text-dim mt-1 text-[12px] leading-relaxed">{error.hint}</div>
        ) : null}
      </div>
      <div className="flex shrink-0 gap-1">
        {onRetry ? (
          <Button size="sm" variant="ghost" onClick={onRetry}>
            重试
          </Button>
        ) : null}
        {onDismiss ? (
          <IconButton size="sm" label="关闭" onClick={onDismiss}>
            <IconClose size={14} />
          </IconButton>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Toast
 * ------------------------------------------------------------------ */

export interface ToastItem {
  id: number;
  kind: 'ok' | 'warn' | 'error' | 'info';
  text: string;
  detail?: string;
}

interface ToastApi {
  push: (kind: ToastItem['kind'], text: string, detail?: string) => void;
  ok: (text: string, detail?: string) => void;
  error: (text: string, detail?: string) => void;
  info: (text: string, detail?: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast 必须在 ToastProvider 内使用');
  return ctx;
}

export function ToastProvider({ children }: { children: ReactNode }): React.ReactElement {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  // Provider 包着整棵树，value 每次渲染都换新对象会让所有 consumer 一起重渲染，
  // 所以这里把它固定下来 —— 内部只用 setState 的函数式更新，不依赖任何外部值。
  const apiValue = useMemo<ToastApi>(() => {
    const push = (kind: ToastItem['kind'], text: string, detail?: string): void => {
      seq.current += 1;
      const id = seq.current;
      // 同时最多留 5 条，再多就把最早的挤掉
      setItems((prev) => [...prev.slice(-4), { id, kind, text, ...(detail ? { detail } : {}) }]);
      // 出错的多留一会儿，用户需要时间读 hint
      window.setTimeout(
        () => setItems((prev) => prev.filter((t) => t.id !== id)),
        kind === 'error' ? 7000 : 3200,
      );
    };

    return {
      push,
      ok: (t, d) => push('ok', t, d),
      error: (t, d) => push('error', t, d),
      info: (t, d) => push('info', t, d),
    };
  }, []);

  const color: Record<ToastItem['kind'], string> = {
    ok: 'var(--ok)',
    warn: 'var(--warn)',
    error: 'var(--danger)',
    info: 'var(--accent)',
  };

  const icon: Record<ToastItem['kind'], ReactNode> = {
    ok: <IconCheck size={15} />,
    warn: <IconAlert size={15} />,
    error: <IconAlert size={15} />,
    info: <IconInfo size={15} />,
  };

  return (
    <ToastContext.Provider value={apiValue}>
      {children}
      <div className="pointer-events-none fixed top-[64px] sm:top-[68px] left-1/2 z-100 flex w-full max-w-[92vw] -translate-x-1/2 flex-col items-center gap-2 px-3 sm:px-4">
        {items.map((t) => (
          <div
            key={t.id}
            className={cx(
              'glass-strong animate-fade-down pointer-events-auto flex items-center gap-2.5 shadow-2xl select-none',
              t.detail ? 'rounded-[16px] px-4 py-2.5 items-start max-w-md w-full' : 'rounded-2xl sm:rounded-full px-4 py-2 w-auto max-w-md',
            )}
            style={{
              backdropFilter: 'blur(24px) saturate(180%)',
              WebkitBackdropFilter: 'blur(24px) saturate(180%)',
              boxShadow: '0 12px 32px -4px rgba(0, 0, 0, 0.6), 0 0 0 1px var(--glass-border-strong)',
            }}
          >
            <span className={cx('shrink-0', t.detail ? 'mt-0.5' : '')} style={{ color: color[t.kind] }}>
              {icon[t.kind]}
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-medium leading-tight break-words sm:whitespace-nowrap">{t.text}</div>
              {t.detail ? (
                <div className="text-dim mt-0.5 text-[11.5px] leading-snug whitespace-normal">{t.detail}</div>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/* ------------------------------------------------------------------ *
 * Modal
 * ------------------------------------------------------------------ */

export function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
  className,
  size,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  className?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}): React.ReactElement | null {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="animate-fade-in fixed inset-0 z-90 flex items-center justify-center p-4"
      style={{ background: 'rgb(0 0 0 / 0.45)', backdropFilter: 'blur(3px)' }}
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cx(
          'glass-strong animate-fade-up flex max-h-[85vh] w-full flex-col overflow-hidden rounded-[20px]',
          size === 'xl'
            ? 'max-w-4xl'
            : size === 'lg'
              ? 'max-w-3xl'
              : size === 'sm'
                ? 'max-w-sm'
                : wide
                  ? 'max-w-2xl'
                  : 'max-w-md',
          className,
        )}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-4 border-b px-4 sm:px-5 py-3 sm:py-3.5 hairline">
          <h3 id={titleId} className="min-w-0 truncate-1 text-[14px] font-semibold">
            {title}
          </h3>
          <IconButton size="sm" label="关闭" onClick={onClose}>
            <IconClose size={15} />
          </IconButton>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-5 py-3.5 sm:py-4">{children}</div>
        {footer ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t px-4 sm:px-5 py-3 sm:py-3.5 hairline">{footer}</div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ *
 * 确认对话框 (ConfirmModal)
 * ------------------------------------------------------------------ */

export function ConfirmModal({
  open,
  onClose,
  onConfirm,
  title = '确认操作',
  message,
  confirmText = '确认',
  cancelText = '取消',
  danger = false,
  loading = false,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title?: string;
  message: ReactNode;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  loading?: boolean;
}): React.ReactElement | null {
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !loading) onClose();
      if (e.key === 'Enter' && !loading) {
        e.preventDefault();
        void onConfirm();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, onConfirm, loading]);

  if (!open) return null;

  return createPortal(
    <div
      className="animate-fade-in fixed inset-0 z-90 flex items-center justify-center p-4 select-none"
      style={{ background: 'rgb(0 0 0 / 0.55)', backdropFilter: 'blur(6px)' }}
      onClick={() => {
        if (!loading) onClose();
      }}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="glass-strong animate-fade-up flex w-full max-w-[420px] flex-col overflow-hidden rounded-[24px] p-6 shadow-2xl"
        style={{
          background: 'var(--glass-bg)',
          backdropFilter: 'blur(36px) saturate(200%)',
          WebkitBackdropFilter: 'blur(36px) saturate(200%)',
          boxShadow: '0 24px 60px -12px rgba(0, 0, 0, 0.75), 0 0 0 1px var(--glass-border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3.5">
          <div
            className={cx(
              'flex size-11 shrink-0 items-center justify-center rounded-full shadow-sm',
              danger ? 'bg-[var(--danger)]/15 text-[var(--danger)]' : 'bg-[var(--accent)]/15 text-[var(--accent)]',
            )}
          >
            {danger ? <IconAlert size={22} /> : <IconInfo size={22} />}
          </div>

          <div className="min-w-0 flex-1 pt-0.5">
            <h3 id={titleId} className="text-[15.5px] font-bold tracking-tight">
              {title}
            </h3>
            <div className="text-dim mt-2 text-[13px] leading-relaxed">
              {message}
            </div>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <Button
            variant="glass"
            disabled={loading}
            onClick={onClose}
            className="rounded-full px-4 text-[13px]"
          >
            {cancelText}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            loading={loading}
            onClick={() => void onConfirm()}
            className={cx(
              'rounded-full px-4 text-[13px] font-semibold',
              danger && '!bg-[var(--danger)] !text-white hover:brightness-110 shadow-md',
            )}
          >
            {confirmText}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ *
 * 进度条
 * ------------------------------------------------------------------ */

export function Progress({
  percent,
  indeterminate,
  color,
}: {
  percent: number;
  indeterminate?: boolean;
  color?: string;
}): React.ReactElement {
  return (
    <div className="progress-track">
      {indeterminate ? (
        <div className="progress-indeterminate h-full" />
      ) : (
        <div
          className="progress-fill"
          style={{ width: `${Math.max(0, Math.min(100, percent))}%`, ...(color ? { background: color } : {}) }}
        />
      )}
    </div>
  );
}

/** 小圆点状态指示 */
export function Dot({ color, pulse }: { color: string; pulse?: boolean }): React.ReactElement {
  return (
    <span
      className={cx('inline-block size-1.5 shrink-0 rounded-full', pulse && 'animate-pulse')}
      style={{ background: color }}
    />
  );
}

/** 细标签，用于 VIP / 无版权 / 平台名 */
export function Tag({
  children,
  color,
  title,
  className,
}: {
  children: ReactNode;
  color?: string;
  title?: string;
  className?: string;
}): React.ReactElement {
  return (
    <span
      title={title}
      className={cx(
        /(?:^|\s)(hidden|block|inline-block|flex|inline-flex|grid)(?:\s|$)/.test(className ?? '')
          ? ''
          : 'inline-flex',
        'h-4.5 shrink-0 items-center rounded-[5px] border px-1.5 text-[10.5px] leading-none font-medium',
        className,
      )}
      style={{
        color: color ?? 'var(--text-tertiary)',
        borderColor: color ? `color-mix(in srgb, ${color} 32%, transparent)` : 'var(--glass-border)',
        background: color ? `color-mix(in srgb, ${color} 11%, transparent)` : 'transparent',
      }}
    >
      {children}
    </span>
  );
}
