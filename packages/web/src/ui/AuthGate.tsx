import { useState, type FormEvent, useEffect, useRef } from 'react';
import { useAuth } from '../lib/auth-context.tsx';
import { BrandLogo } from './BrandLogo.tsx';
import { Button, Input, cx } from './base.tsx';
import { IconEye, IconEyeOff, IconLock, IconMoon, IconSun } from './icons.tsx';

export function AuthGate({ children }: { children: React.ReactNode }): React.ReactElement {
  const { isAuthenticated, checking, login } = useAuth();
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [isShaking, setIsShaking] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const saved = localStorage.getItem('fm-theme');
    if (saved === 'light' || saved === 'dark') {
      setTheme(saved);
      document.documentElement.dataset['theme'] = saved;
    }
  }, []);

  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    setTheme(next);
    localStorage.setItem('fm-theme', next);
    document.documentElement.dataset['theme'] = next;
  };

  useEffect(() => {
    if (!checking && !isAuthenticated) {
      const timer = setTimeout(() => inputRef.current?.focus(), 100);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [checking, isAuthenticated]);

  if (checking) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[var(--bg-base)] text-[var(--text-secondary)] text-[13px]">
        正在校验访问状态…
      </div>
    );
  }

  if (isAuthenticated) {
    return <>{children}</>;
  }

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (submitting) return;
    const trimmed = password.trim();
    if (!trimmed) {
      setError('请输入访问密码');
      setIsShaking(true);
      setTimeout(() => setIsShaking(false), 450);
      return;
    }

    setSubmitting(true);
    setError(null);
    const res = await login(trimmed);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error ?? '密码错误，请重新输入');
      setIsShaking(true);
      setTimeout(() => setIsShaking(false), 450);
      inputRef.current?.select();
    }
  };

  return (
    <div className="relative min-h-screen w-full flex flex-col items-center justify-center p-4 overflow-hidden select-none bg-[var(--bg-base)] text-[var(--text-primary)]">
      {/* 背景环境光晕 */}
      <div
        className="pointer-events-none absolute -top-40 -left-40 size-[520px] rounded-full opacity-20 blur-3xl"
        style={{ background: 'radial-gradient(circle, var(--accent) 0%, transparent 70%)' }}
      />
      <div
        className="pointer-events-none absolute -bottom-40 -right-40 size-[520px] rounded-full opacity-15 blur-3xl"
        style={{ background: 'radial-gradient(circle, #a855f7 0%, transparent 70%)' }}
      />

      {/* 右上角主题切换 */}
      <div className="absolute top-5 right-5 z-20">
        <button
          type="button"
          onClick={toggleTheme}
          className="size-9 rounded-full glass flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-all active:scale-95"
          title={theme === 'light' ? '切换到深色' : '切换到浅色'}
        >
          {theme === 'light' ? <IconMoon size={16} /> : <IconSun size={16} />}
        </button>
      </div>

      {/* 密码验证卡片 */}
      <div
        className={cx(
          'relative z-10 w-full max-w-[400px] glass rounded-3xl p-8 sm:p-9 shadow-2xl transition-all duration-200 border border-[var(--glass-border-strong)]',
          isShaking && 'animate-[shake_0.4s_ease-in-out]',
        )}
      >
        <div className="flex flex-col items-center text-center">
          <BrandLogo size="lg" className="mb-4" />
          <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
            访问验证
          </h1>
          <p className="mt-2 text-[13px] text-[var(--text-secondary)] leading-relaxed">
            本网站已开启访问保护，请输入访问密码以继续使用
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-7 flex flex-col gap-4">
          <div>
            <Input
              ref={inputRef}
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              placeholder="请输入访问密码"
              sizeVariant="lg"
              leading={<IconLock size={18} className="text-[var(--text-secondary)]" />}
              trailing={
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPassword(!showPassword)}
                  className="p-1 text-[var(--text-tertiary)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
                  title={showPassword ? '隐藏密码' : '显示密码'}
                >
                  {showPassword ? <IconEyeOff size={16} /> : <IconEye size={16} />}
                </button>
              }
              className={error ? '!border-[var(--danger)] !border-opacity-80' : ''}
              autoComplete="current-password"
            />
            {error && (
              <p className="mt-2 px-1 text-left text-[12px] text-[var(--danger)] animate-fade-in flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-[var(--danger)] inline-block" />
                {error}
              </p>
            )}
          </div>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            loading={submitting}
            className="w-full !rounded-full text-[14.5px] font-medium shadow-md hover:shadow-lg transition-all"
          >
            确认进入
          </Button>

          <div className="mt-1 flex items-center justify-center gap-1.5 text-[11.5px] text-[var(--text-tertiary)]">
            <span className="text-[var(--ok)] font-bold">✓</span>
            <span>已启用设备本地记忆，验证通过后无需重复输入</span>
          </div>
        </form>
      </div>
    </div>
  );
}
