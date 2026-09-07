import {
  createContext,
  useCallback,
  useContext,
  useState,
  type ReactNode,
} from 'react';

/** 允许访问的密码列表 */
export const ALLOWED_PASSWORDS = ['yjnb888', '19146717279', '15613233830'] as const;

/** 本地持久化保存访问授权密码的 localStorage 键名 */
export const STORAGE_AUTH_KEY = 'fm_site_access_pwd';

interface AuthContextValue {
  isAuthenticated: boolean;
  login: (pwd: string) => boolean;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth 必须在 AuthProvider 内使用');
  return ctx;
}

export function verifyPassword(pwd: string): boolean {
  const trimmed = pwd.trim();
  return ALLOWED_PASSWORDS.some((p) => p === trimmed);
}

export function AuthProvider({ children }: { children: ReactNode }): React.ReactElement {
  const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_AUTH_KEY);
      return saved ? verifyPassword(saved) : false;
    } catch {
      return false;
    }
  });

  const login = useCallback((pwd: string): boolean => {
    if (verifyPassword(pwd)) {
      try {
        localStorage.setItem(STORAGE_AUTH_KEY, pwd.trim());
      } catch {
        // ignore
      }
      setIsAuthenticated(true);
      return true;
    }
    return false;
  }, []);

  const logout = useCallback(() => {
    try {
      localStorage.removeItem(STORAGE_AUTH_KEY);
    } catch {
      // ignore
    }
    setIsAuthenticated(false);
  }, []);

  return (
    <AuthContext.Provider value={{ isAuthenticated, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}
