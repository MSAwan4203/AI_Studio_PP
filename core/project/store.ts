import type {
  ProjectContext,
  ProjectContextCreateInput,
  ProjectContextState,
  ProjectContextUpdateInput,
  ProjectConversation,
  ProjectConversationInput,
  ProjectPromptContext,
} from './types';
import { PROJECT_UNTITLED_CONVERSATION, isPlaceholderProjectConversationTitle } from './title';
import { withSyncLocalStateLock } from '../persistence/local-state-lock';
import {
  createChromeStorageSlot,
  createVersionedRepository,
} from '../persistence/versioned-repository';
import {
  assertMemoryRecordsValidAlreadyLocked,
  deleteMemoriesForProjectAlreadyLocked,
} from '../memory/store';
import {
  createEmptyProjectContextState,
  projectContextCodec,
  removeProjectFromLegacyFields,
} from './codec';

export const PROJECT_CONTEXT_STORAGE_KEY = 'deepseek_pp_project_context';
const PROJECT_CONTEXT_MAX_QUOTA_RATIO = 0.25;

const projectContextRepository = createVersionedRepository({
  label: 'projectContext',
  createDefault: createEmptyProjectContextState,
  codec: projectContextCodec,
  storage: createChromeStorageSlot(PROJECT_CONTEXT_STORAGE_KEY, {
    maxQuotaRatio: PROJECT_CONTEXT_MAX_QUOTA_RATIO,
  }),
  lock: withSyncLocalStateLock,
});

export async function getProjectContextState(): Promise<ProjectContextState> {
  return projectContextRepository.read();
}

export async function getProjectContextStateAlreadyLocked(): Promise<ProjectContextState> {
  return projectContextRepository.readAlreadyLocked();
}

export async function saveProjectContextStateForSyncApply(
  state: ProjectContextState,
): Promise<void> {
  await projectContextRepository.replaceAlreadyLocked(state);
}

async function writeProjectContextState(state: ProjectContextState): Promise<void> {
  await projectContextRepository.writeAfterReadAlreadyLocked(state);
}

export async function createProjectContext(
  input: ProjectContextCreateInput,
): Promise<ProjectContext> {
  return projectContextRepository.mutate((state) => {
    const now = Date.now();
    const project: ProjectContext = {
      id: crypto.randomUUID(),
      name: requiredTrimmed(input.name, 'Project name'),
      description: String(input.description ?? '').trim(),
      instructions: String(input.instructions ?? '').trim(),
      createdAt: now,
      updatedAt: now,
    };
    return {
      nextState: {
        ...state,
        projects: [...state.projects, project],
      },
      result: project,
      changed: true,
    };
  });
}

export async function updateProjectContext(
  projectId: string,
  patch: ProjectContextUpdateInput,
): Promise<ProjectContext> {
  return projectContextRepository.mutate((state) => {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) throw new Error(`Project not found: ${projectId}`);

    const nextProject: ProjectContext = {
      ...project,
      ...(patch.name === undefined ? {} : { name: requiredTrimmed(patch.name, 'Project name') }),
      ...(patch.description === undefined ? {} : { description: String(patch.description).trim() }),
      ...(patch.instructions === undefined
        ? {}
        : { instructions: String(patch.instructions).trim() }),
      updatedAt: Date.now(),
    };

    return {
      nextState: {
        ...state,
        projects: state.projects.map((item) => (item.id === projectId ? nextProject : item)),
      },
      result: nextProject,
      changed: true,
    };
  });
}

export async function stageDeleteProjectContextAndMemoriesAlreadyLocked(
  projectId: string,
): Promise<() => Promise<number>> {
  const state = await projectContextRepository.readAlreadyLocked();
  await assertMemoryRecordsValidAlreadyLocked();
  return async () => {
    await deleteProjectContextState(state, projectId);
    return deleteMemoriesForProjectAlreadyLocked(projectId);
  };
}

async function deleteProjectContextState(
  state: ProjectContextState,
  projectId: string,
): Promise<void> {
  await writeProjectContextState(
    removeProjectFromLegacyFields(
      {
        ...state,
        projects: state.projects.filter((project) => project.id !== projectId),
        conversations: state.conversations.filter(
          (conversation) => conversation.projectId !== projectId,
        ),
        pendingProjectId: state.pendingProjectId === projectId ? null : state.pendingProjectId,
      },
      projectId,
    ),
  );
}

export async function addConversationToProject(
  projectId: string,
  input: ProjectConversationInput,
): Promise<ProjectConversation> {
  return projectContextRepository.mutate((state) =>
    addConversationToProjectState(state, projectId, input),
  );
}

function addConversationToProjectState(
  state: ProjectContextState,
  projectId: string,
  input: ProjectConversationInput,
): { nextState: ProjectContextState; result: ProjectConversation; changed: boolean } {
  const project = state.projects.find((item) => item.id === projectId);
  if (!project) throw new Error(`Project not found: ${projectId}`);

  const now = Date.now();
  const conversationId = requiredTrimmed(input.conversationId, 'Conversation id');
  const existing = state.conversations.find((item) => item.conversationId === conversationId);
  const conversation: ProjectConversation = {
    conversationId,
    projectId,
    title: selectConversationTitle(input.title, existing?.title),
    url: normalizeConversationUrl(input.url ?? existing?.url),
    addedAt: existing?.addedAt ?? now,
    lastSeenAt: now,
  };

  return {
    nextState: {
      ...state,
      projects: state.projects.map((item) =>
        item.id === projectId ? { ...item, updatedAt: now } : item,
      ),
      conversations: [
        ...state.conversations.filter((item) => item.conversationId !== conversationId),
        conversation,
      ],
      pendingProjectId: state.pendingProjectId === projectId ? null : state.pendingProjectId,
    },
    result: conversation,
    changed: true,
  };
}

export async function refreshProjectConversation(
  input: ProjectConversationInput,
): Promise<ProjectConversation | null> {
  return projectContextRepository.mutate((state) => {
    const conversationId = requiredTrimmed(input.conversationId, 'Conversation id');
    const existing = state.conversations.find((item) => item.conversationId === conversationId);
    if (!existing) return { nextState: state, result: null, changed: false };

    const now = Date.now();
    const conversation: ProjectConversation = {
      ...existing,
      title: selectConversationTitle(input.title, existing.title),
      url: normalizeConversationUrl(input.url ?? existing.url),
      lastSeenAt: now,
    };

    return {
      nextState: {
        ...state,
        projects: state.projects.map((item) =>
          item.id === existing.projectId ? { ...item, updatedAt: now } : item,
        ),
        conversations: state.conversations.map((item) =>
          item.conversationId === conversationId ? conversation : item,
        ),
      },
      result: conversation,
      changed: true,
    };
  });
}

export async function removeConversationFromProject(conversationId: string): Promise<void> {
  await projectContextRepository.mutate((state) => ({
    nextState: {
      ...state,
      conversations: state.conversations.filter((item) => item.conversationId !== conversationId),
    },
    result: undefined,
    changed: true,
  }));
}

export async function setPendingProjectContext(projectId: string | null): Promise<void> {
  await projectContextRepository.mutate((state) => {
    const exists = projectId === null || state.projects.some((project) => project.id === projectId);
    if (!exists) throw new Error(`Project not found: ${projectId}`);
    return {
      nextState: {
        ...state,
        pendingProjectId: projectId,
      },
      result: undefined,
      changed: true,
    };
  });
}

export async function bindPendingProjectConversation(
  input: ProjectConversationInput,
): Promise<ProjectConversation | null> {
  return projectContextRepository.mutate((state) => {
    if (!state.pendingProjectId) return { nextState: state, result: null, changed: false };
    const projectExists = state.projects.some((project) => project.id === state.pendingProjectId);
    if (!projectExists) {
      return {
        nextState: { ...state, pendingProjectId: null },
        result: null,
        changed: true,
      };
    }
    return addConversationToProjectState(state, state.pendingProjectId, input);
  });
}

export async function getProjectForConversation(
  conversationId: string,
): Promise<ProjectContext | null> {
  const state = await getProjectContextState();
  const membership = state.conversations.find((item) => item.conversationId === conversationId);
  if (!membership) return null;
  return state.projects.find((project) => project.id === membership.projectId) ?? null;
}

export async function getProjectPromptContextForConversation(
  conversationId: string,
): Promise<ProjectPromptContext | null> {
  const state = await getProjectContextState();
  const membership = state.conversations.find((item) => item.conversationId === conversationId);
  if (!membership) return null;
  const project = state.projects.find((item) => item.id === membership.projectId);
  if (!project) return null;
  const instructions = project.instructions.trim();
  if (!instructions) return null;
  return {
    projectId: project.id,
    projectName: project.name,
    instructions,
  };
}

export function formatProjectPromptContext(context: ProjectPromptContext): string {
  return [
    '## Project Context',
    `Project: ${context.projectName}`,
    '',
    '### Project Instructions',
    context.instructions,
  ]
    .join('\n')
    .trim();
}

function requiredTrimmed(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} is required.`);
  }
  return value.trim();
}

function normalizeConversationTitle(value: unknown): string {
  if (typeof value !== 'string') return PROJECT_UNTITLED_CONVERSATION;
  const title = value.trim();
  if (!title || isPlaceholderProjectConversationTitle(title)) return PROJECT_UNTITLED_CONVERSATION;
  return title;
}

function selectConversationTitle(incoming: unknown, existing: unknown): string {
  const incomingTitle = typeof incoming === 'string' ? incoming.trim() : '';
  if (incomingTitle && !isPlaceholderProjectConversationTitle(incomingTitle)) return incomingTitle;
  return normalizeConversationTitle(existing);
}

function normalizeConversationUrl(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim();
}
