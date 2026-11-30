import React, { createContext, useContext, useEffect, useState, useCallback } from "react";
import { api } from "../api/client";
import { ApiError, type User } from "../types/api";

interface AuthContextType {
  user: User | null;
  loading: boolean;
  error: string | null;
  login: (email: string, password: string, ownerApprovalPassword?: string) => Promise<void>;
  register: (email: string, password: string, displayName?: string, ownerApprovalPassword?: string) => Promise<void>;
  logout: () => Promise<void>;
  clearError: () => void;
}

export const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const clearError = () => setError(null);

  const restoreUser = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getMe();
      setUser(data.user);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    restoreUser();
  }, [restoreUser]);

  const login = async (email: string, password: string, ownerApprovalPassword?: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.login({ email, password, ownerApprovalPassword });
      setUser(data.user);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Failed to sign in. Please check your credentials.";
      setError(msg);
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const register = async (email: string, password: string, displayName?: string, ownerApprovalPassword?: string) => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.register({ email, password, displayName, ownerApprovalPassword });
      setUser(data.user);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Registration failed. Please check your details.";
      setError(msg);
      throw err;
    } finally {
      setLoading(false);
    }
  };

  const logout = async () => {
    setLoading(true);
    try {
      await api.logout();
    } catch {
      // Continue clearing client state regardless of server response
    } finally {
      setUser(null);
      setLoading(false);
    }
  };

  return (
    <AuthContext.Provider value={{ user, loading, error, login, register, logout, clearError }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
