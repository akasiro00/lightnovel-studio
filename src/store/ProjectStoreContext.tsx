import React, { createContext, useContext } from 'react';
import type { Project } from '../types';
import type { OperationOptions } from './operation-gate';

export interface ProjectSession {
  saveNow(): Promise<void>;
  reload(): Promise<void>;
  runExclusive<T>(work: () => Promise<T>, options?: OperationOptions & { alreadySyncing?: boolean }): Promise<T>;
  getCurrent(): Project | null;
  onError(error: unknown): void;
}

const ProjectSessionContext = createContext<ProjectSession | null>(null);

export function ProjectSessionProvider({ value, children }: { value: ProjectSession; children: React.ReactNode }) {
  return <ProjectSessionContext.Provider value={value}>{children}</ProjectSessionContext.Provider>;
}

export function useProjectSession(): ProjectSession {
  const session = useContext(ProjectSessionContext);
  if (!session) throw new Error('作品会话尚未初始化。');
  return session;
}

export function withSavedProject<T>(session: ProjectSession, projectId: string, work: () => Promise<T>) {
  return session.runExclusive(async () => {
    await session.saveNow();
    if (session.getCurrent()?.id !== projectId) throw new Error('当前作品已切换');
    const result = await work();
    await session.reload();
    return result;
  });
}
