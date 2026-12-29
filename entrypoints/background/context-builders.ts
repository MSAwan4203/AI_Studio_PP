import { DEFAULT_LOCALE, type SupportedLocale } from '../../core/i18n/background';
import {
  estimateTokens,
  formatMemoriesBlock,
  getMemoryBudget,
  selectMemories,
} from '../../core/memory/selector';
import {
  shouldInjectPresetForTurn,
  type PromptInjectionSettings,
} from '../../core/prompt/settings';
import { filterRetiredModelFacingTools } from '../../core/tool/model-facing';
import type { Memory, Skill, SystemPromptPreset, ToolDescriptor } from '../../core/types';
import type { ChatPromptBuildRequest } from './chat-runtime-service';

export interface ComposeAiStudioContextInput {
  prompt?: string;
  memories: readonly Memory[];
  activePreset: SystemPromptPreset | null;
  skills: readonly Skill[];
  toolDescriptors: readonly ToolDescriptor[];
  promptSettings: PromptInjectionSettings;
  locale?: SupportedLocale;
}

export interface BuildLocalBackendSystemInstructionInput {
  request: ChatPromptBuildRequest;
  memories: readonly Memory[];
  activePreset: SystemPromptPreset | null;
  skills: readonly Skill[];
  promptSettings: PromptInjectionSettings;
  locale?: SupportedLocale;
}

function buildUserMemoriesSection(
  prompt: string,
  memories: readonly Memory[],
  memoryEnabled: boolean,
  locale: SupportedLocale,
): string | null {
  if (!memoryEnabled) return null;
  const globalMemories = memories.filter(
    (memory) => memory.scope !== 'project' && memory.content.trim().length > 0,
  );
  if (globalMemories.length === 0) return null;

  const budget = getMemoryBudget(estimateTokens(prompt));
  const selected = selectMemories(prompt, globalMemories, { budget });
  if (selected.length === 0) return null;

  return `# User Memories\n${formatMemoriesBlock(selected, locale)}`;
}

export function renderAiStudioContext(input: ComposeAiStudioContextInput): string {
  const {
    prompt = '',
    memories,
    activePreset,
    skills,
    toolDescriptors,
    promptSettings,
    locale = DEFAULT_LOCALE,
  } = input;

  const sections: string[] = [];

  if (promptSettings.systemPromptEnabled && activePreset?.content?.trim()) {
    sections.push(`# Active Preset: ${activePreset.name}\n${activePreset.content.trim()}`);
  }

  const effectivePrompt = typeof prompt === 'string' ? prompt.trim() : '';
  const memoriesSection = buildUserMemoriesSection(
    effectivePrompt,
    memories,
    promptSettings.memoryEnabled,
    locale,
  );
  if (memoriesSection) {
    sections.push(memoriesSection);
  }

  const enabledSkills = skills.filter(
    (skill) => skill.enabled !== false && skill.instructions?.trim(),
  );
  if (enabledSkills.length > 0) {
    const skillBlocks = enabledSkills.slice(0, 12).map((skill) => {
      const desc = skill.description ? ` — ${skill.description}` : '';
      return `## /${skill.name}${desc}\n${skill.instructions.trim()}`;
    });
    sections.push(`# Active Skills\n${skillBlocks.join('\n\n')}`);
  }

  const enabledTools = filterRetiredModelFacingTools(
    toolDescriptors.filter((descriptor) => descriptor.execution.enabled),
  );
  if (enabledTools.length > 0) {
    const toolLines = enabledTools.slice(0, 40).map((tool) => {
      const props =
        tool.inputSchema?.properties && typeof tool.inputSchema.properties === 'object'
          ? Object.keys(tool.inputSchema.properties as Record<string, unknown>)
          : [];
      const argHint = props.length > 0 ? ` (args: ${props.join(', ')})` : '';
      const modeTag = tool.execution.risk === 'low' ? '[auto]' : '[approval]';
      return `- ${tool.invocationName} ${modeTag}${argHint}: ${tool.description}`;
    });
    sections.push(
      `# Local, MCP & Agent Tools Available\n` +
        `To execute a tool from Google AI Studio, emit an XML block on its own line:\n` +
        `<tool_call name="tool_name">{"arg":"value"}</tool_call>\n` +
        `Tools marked [auto] (read-only workspace/MCP tools, memory_save, skill_draft_create) run automatically and return a <tool_result> reply.\n\n` +
        `Available tools:\n${toolLines.join('\n')}`,
    );
  }

  sections.push(
    `# Autonomous Memory & Reusable Skills\n` +
      `- Auto-Save Memories: When you learn durable facts over time (user preferences, tech stack, GitHub repos, Sentry projects, Cloudflare setup, coding conventions, or recurring constraints), proactively save them with:\n` +
      `  <tool_call name="memory_save">{"type":"user|topic|feedback|reference","name":"Short title","content":"Concise fact","tags":["tag"]}</tool_call>\n` +
      `- Custom & Auto-Reusable Skills: When the user asks you to create a custom skill, OR when you notice a repeatable multi-step workflow (e.g., Sentry error triage, PR review checklist, Cloudflare audit) worth reusing across future chats, create and save it directly with:\n` +
      `  <tool_call name="skill_draft_create">{"name":"kebab-case-name","description":"When to use this skill","instructions":"Detailed step-by-step reusable workflow (>=40 chars)","memoryEnabled":true}</tool_call>`,
  );

  if (promptSettings.forceResponseLanguage && promptSettings.forceResponseLanguage !== 'auto') {
    sections.push(
      `# Response Language\nAlways respond in ${promptSettings.forceResponseLanguage}.`,
    );
  }

  return sections.join('\n\n');
}

export function renderLocalBackendSystemInstruction(
  input: BuildLocalBackendSystemInstructionInput,
): string {
  const {
    request,
    memories,
    activePreset,
    skills,
    promptSettings,
    locale = DEFAULT_LOCALE,
  } = input;

  const shouldInjectPreset = shouldInjectPresetForTurn({
    hasActivePreset: Boolean(activePreset),
    isFirstMessage: request.isFirstMessage,
    messageCount: request.messageCount,
    cadence: promptSettings.presetCadence,
  });

  const sections: string[] = [];

  if (promptSettings.systemPromptEnabled && shouldInjectPreset && activePreset?.content?.trim()) {
    sections.push(`# Active Preset: ${activePreset.name}\n${activePreset.content.trim()}`);
  }

  const memoriesSection = buildUserMemoriesSection(
    request.prompt,
    memories,
    promptSettings.memoryEnabled,
    locale,
  );
  if (memoriesSection) {
    sections.push(memoriesSection);
  }

  const enabledSkills = skills.filter(
    (skill) => skill.enabled !== false && skill.instructions?.trim(),
  );
  const matchedSlashSkills = enabledSkills.filter((skill) =>
    request.prompt.includes(`/${skill.name}`),
  );
  if (matchedSlashSkills.length > 0) {
    const blocks = matchedSlashSkills.map(
      (skill) => `## /${skill.name}\n${skill.instructions.trim()}`,
    );
    sections.push(`# Invoked Skills\n${blocks.join('\n\n')}`);
  }

  if (promptSettings.forceResponseLanguage && promptSettings.forceResponseLanguage !== 'auto') {
    sections.push(
      `# Response Language\nAlways respond in ${promptSettings.forceResponseLanguage}.`,
    );
  }

  return sections.join('\n\n');
}
