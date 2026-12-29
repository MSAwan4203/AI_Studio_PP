import { buildPromptAugmentation } from '../../core/prompt';
import type { SupportedLocale } from '../../core/i18n';
import { filterMemoriesByProjectScope } from '../../core/memory/scope';
import { projectMcpCapabilityDescriptors } from '../../core/mcp/capability-projection';
import { filterSidepanelChatToolDescriptors } from '../../core/tool/sidepanel';
import { filterRetiredModelFacingTools } from '../../core/tool/model-facing';
import { shouldInjectPresetForTurn } from '../../core/prompt/settings';
import type {
  McpCapabilitySettings,
  Memory,
  ProjectContext,
  PromptInjectionSettings,
  Skill,
  SystemPromptPreset,
  ToolDescriptor,
} from '../../core/types';
import type { ChatPromptBuildRequest } from './chat-runtime-service';

export type ProjectForConversationResolver = (
  conversationId: string,
) => Promise<ProjectContext | null>;

export async function resolveMemoriesForChatSession(
  memories: readonly Memory[],
  chatSessionId: string | null | undefined,
  getProjectForConversation: ProjectForConversationResolver,
): Promise<Memory[]> {
  const project = chatSessionId ? await getProjectForConversation(chatSessionId) : null;
  return filterMemoriesByProjectScope(memories, project?.id ?? null);
}

export interface SidepanelPromptBuilderDeps {
  getAllMemories(): Promise<Memory[]>;
  getActivePreset(): Promise<SystemPromptPreset | null>;
  getRuntimeToolDescriptors(locale: SupportedLocale): Promise<ToolDescriptor[]>;
  getPromptInjectionSettings(): Promise<PromptInjectionSettings>;
  getMcpCapabilitySettings(): Promise<McpCapabilitySettings>;
  getProjectForConversation: ProjectForConversationResolver;
  locale: SupportedLocale;
}

export async function buildInteractiveSidepanelPrompt(
  request: ChatPromptBuildRequest,
  deps: SidepanelPromptBuilderDeps,
): Promise<{
  augmented: string;
  enabledDescriptors: ToolDescriptor[];
}> {
  const [memories, activePreset, toolDescriptors, promptSettings, mcpSettings, project] =
    await Promise.all([
      deps.getAllMemories(),
      deps.getActivePreset(),
      deps.getRuntimeToolDescriptors(deps.locale),
      deps.getPromptInjectionSettings(),
      deps.getMcpCapabilitySettings(),
      request.chatSessionId
        ? deps.getProjectForConversation(request.chatSessionId)
        : Promise.resolve(null),
    ]);

  const shouldInjectPreset = shouldInjectPresetForTurn({
    hasActivePreset: Boolean(activePreset),
    isFirstMessage: request.isFirstMessage,
    messageCount: request.messageCount,
    cadence: promptSettings.presetCadence,
  });

  const sidepanelDescriptors = filterSidepanelChatToolDescriptors(toolDescriptors);
  const enabledDescriptors = projectMcpCapabilityDescriptors({
    descriptors: sidepanelDescriptors,
    settings: mcpSettings,
    intent: request.prompt,
  }).descriptors;
  // Model-facing retirement (drop plugin artifact extension): the sidepanel
  // prompt must never list the retired artifact tools, or the model keeps
  // delivering files as artifact XML. The EXECUTION catalog (enabledDescriptors)
  // stays intact so residual artifact XML from in-flight sessions is still
  // parsed and executed instead of leaking into the displayed markdown.
  const modelFacingDescriptors = filterRetiredModelFacingTools(enabledDescriptors);
  const scopedMemories = filterMemoriesByProjectScope(memories, project?.id ?? null);
  const { augmented } = buildPromptAugmentation(request.prompt, {
    memories: scopedMemories,
    presetContent: shouldInjectPreset ? (activePreset?.content ?? null) : null,
    toolDescriptors: modelFacingDescriptors,
    thinkingEnabled: false,
    locale: deps.locale,
    memoryEnabled: promptSettings.memoryEnabled,
    systemPromptEnabled: promptSettings.systemPromptEnabled,
    forceResponseLanguage:
      promptSettings.forceResponseLanguage === 'auto' ? null : promptSettings.forceResponseLanguage,
  });

  return { augmented, enabledDescriptors };
}

export interface AiStudioContextComposerDeps {
  getAllMemories(): Promise<Memory[]>;
  getActivePreset(): Promise<SystemPromptPreset | null>;
  getAllSkills(options: { locale: SupportedLocale }): Promise<Skill[]>;
  getRuntimeToolDescriptors(locale: SupportedLocale): Promise<ToolDescriptor[]>;
  getPromptInjectionSettings(): Promise<PromptInjectionSettings>;
  getProjectForConversation: ProjectForConversationResolver;
  locale: SupportedLocale;
}

export async function composeInteractiveAiStudioContext(
  chatSessionId: string | null | undefined,
  deps: AiStudioContextComposerDeps,
): Promise<string> {
  const [memories, activePreset, skills, toolDescriptors, promptSettings, project] =
    await Promise.all([
      deps.getAllMemories(),
      deps.getActivePreset(),
      deps.getAllSkills({ locale: deps.locale }),
      deps.getRuntimeToolDescriptors(deps.locale),
      deps.getPromptInjectionSettings(),
      chatSessionId ? deps.getProjectForConversation(chatSessionId) : Promise.resolve(null),
    ]);

  const sections: string[] = [];

  if (promptSettings.systemPromptEnabled && activePreset?.content?.trim()) {
    sections.push(`# Active Preset: ${activePreset.name}\n${activePreset.content.trim()}`);
  }

  const eligibleMemories = filterMemoriesByProjectScope(memories, project?.id ?? null).filter(
    (memory) => memory.content.trim(),
  );
  if (promptSettings.memoryEnabled && eligibleMemories.length > 0) {
    const lines = eligibleMemories
      .slice(0, 40)
      .map((memory) => `- [${memory.type}] ${memory.content.trim()}`);
    sections.push(`# User Memories\n${lines.join('\n')}`);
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

export interface LocalBackendSystemInstructionDeps {
  getAllMemories(): Promise<Memory[]>;
  getActivePreset(): Promise<SystemPromptPreset | null>;
  getAllSkills(options: { locale: SupportedLocale }): Promise<Skill[]>;
  getPromptInjectionSettings(): Promise<PromptInjectionSettings>;
  getProjectForConversation: ProjectForConversationResolver;
  locale: SupportedLocale;
}

export async function buildInteractiveLocalBackendSystemInstruction(
  request: ChatPromptBuildRequest,
  deps: LocalBackendSystemInstructionDeps,
): Promise<string> {
  const [memories, activePreset, skills, promptSettings, project] = await Promise.all([
    deps.getAllMemories(),
    deps.getActivePreset(),
    deps.getAllSkills({ locale: deps.locale }),
    deps.getPromptInjectionSettings(),
    request.chatSessionId
      ? deps.getProjectForConversation(request.chatSessionId)
      : Promise.resolve(null),
  ]);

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

  const eligibleMemories = filterMemoriesByProjectScope(memories, project?.id ?? null).filter(
    (memory) => memory.content.trim(),
  );
  if (promptSettings.memoryEnabled && eligibleMemories.length > 0) {
    const lines = eligibleMemories
      .slice(0, 40)
      .map((memory) => `- [${memory.type}] ${memory.content.trim()}`);
    sections.push(`# User Memories\n${lines.join('\n')}`);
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
