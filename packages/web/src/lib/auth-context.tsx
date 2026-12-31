import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import {
  LEGACY_AUTH_PWD_KEY,
  authHeaders,
  clearAuthToken,
  getAuthToken,
  setAuthToken,
  subscribeUnauthorized,
} from './auth-token.ts';

interface AuthContextValue {
  isAuthenticated: boolean;
  checking: boolean;
  authEnabled: boolean;
  login: (pwd: string) => Promise<{ ok: boolean; error?: string }>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}

async function loginWithServer(
  password: string,
): Promise<{ ok: boolean; token?: string; enabled?: boolean; error?: string }> {
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: password.trim() }),
    });
    const json = (await res.json()) as
      | { ok: true; data: { enabled: boolean; token: string; expiresAt: number } }
      | { ok: false; error: { code: string; message: string } };
    if (!json.ok) {
      return { ok: false, error: json.error.message || '密码错误，请重新输入' };
    }
    return { ok: true, token: json.data.token, enabled: json.data.enabled };
  } catch {
    return { ok: false, error: '无法连接服务，请稍后重试' };
  }
}

export function AuthProvider({ children }: { children: ReactNode }): React.ReactElement {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);
  const [checking, setChecking] = useState<boolean>(true);
  const [authEnabled, setAuthEnabled] = useState<boolean>(true);

  useEffect(() => {
    return subscribeUnauthorized(() => {
      setIsAuthenticated(false);
    });
  }, []);

  // 启动时向服务端核对门禁开关与已有 Token，同时静默迁移旧版浏览器里存的访问密码
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const res = await fetch('/api/auth/status', {
          headers: authHeaders(),
        });
        const json = (await res.json()) as
          | { ok: true; data: { enabled: boolean; authenticated: boolean } }
          | { ok: false };

        if (!active) return;

        if (json.ok) {
          setAuthEnabled(json.data.enabled);
          if (!json.data.enabled || json.data.authenticated) {
            setIsAuthenticated(true);
            setChecking(false);
            return;
          }
        }

        // 无有效 Token 时尝试用历史存储的明文密码静默换取 Token 并清理旧字段
        let legacyPwd = '';
        try {
          legacyPwd = localStorage.getItem(LEGACY_AUTH_PWD_KEY)?.trim() ?? '';
        } catch {
          // ignore
        }

        if (legacyPwd) {
          const migrated = await loginWithServer(legacyPwd);
          if (!active) return;
          try {
            localStorage.removeItem(LEGACY_AUTH_PWD_KEY);
          } catch {
            // ignore
          }
          if (migrated.ok) {
            if (migrated.token) setAuthToken(migrated.token);
            setIsAuthenticated(true);
            setChecking(false);
            return;
          }
        }

        if (getAuthToken()) clearAuthToken();
        setIsAuthenticated(false);
      } catch {
        // 后端短暂不可达时，若本地已有 Token 先放行渲染，后续接口自动校验
        if (active && getAuthToken()) {
          setIsAuthenticated(true);
        }
      } finally {
        if (active) setChecking(false);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (pwd: string): Promise<{ ok: boolean; error?: string }> => {
    const res = await loginWithServer(pwd);
    if (res.ok) {
      if (res.token) setAuthToken(res.token);
      setIsAuthenticated(true);
      return { ok: true };
    }
    return { ok: false, ...(res.error ? { error: res.error } : {}) };
  }, []);

  const logout = useCallback(() => {
    clearAuthToken();
    setIsAuthenticated(false);
  }, []);

  return (
    <AuthContext.Provider value={{ isAuthenticated, checking, authEnabled, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}
