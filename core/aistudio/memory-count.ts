import { readAiStudioSessionId } from './dom-adapter';
import { filterMemoriesByProjectScope } from '../memory/scope';
import type { Memory, ProjectContextState } from '../types';

export function resolveAiStudioProjectIdForUrl(
  projectState: ProjectContextState | null | undefined,
  url: string | undefined,
): string | null {
  if (!projectState) return null;
  const sessionId = readAiStudioSessionId(url);
  if (!sessionId) return null;
  const membership = projectState.conversations.find(
    (item) => item.conversationId === sessionId,
  );
  if (!membership) return null;
  const projectExists = projectState.projects.some(
    (project) => project.id === membership.projectId,
  );
  return projectExists ? membership.projectId : null;
}

export function countEligibleAiStudioMemories(
  memories: readonly Memory[],
  projectState: ProjectContextState | null | undefined,
  url: string | undefined,
): number {
  const projectId = resolveAiStudioProjectIdForUrl(projectState, url);
  return filterMemoriesByProjectScope(memories, projectId).length;
}
