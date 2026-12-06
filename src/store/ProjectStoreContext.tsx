import React, { createContext, useContext } from 'react';
import type { Project } from '../types';

export interface ProjectSession {
  saveNow(): Promise<void>;
  reload(): Promise<void>;
  runExclusive<T>(work: () => Promise<T>): Promise<T>;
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
