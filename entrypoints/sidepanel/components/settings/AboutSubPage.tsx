import { useI18n } from '../../i18n';
import { SettingsSection } from './primitives';
import type { SettingsState } from '../../controllers/useSettingsController';

export default function AboutSubPage({ state }: { state: SettingsState }) {
  const { t } = useI18n();
  return (
    <div className="space-y-5">
      <SettingsSection
        title={t('sidepanel.settings.aboutSection')}
        description={t('sidepanel.settings.aboutTagline')}
      >
        <div className="flex items-center gap-2.5">
          <div
            className="w-8 h-8 rounded-lg flex items-center justify-center text-white text-[11px] font-bold"
            style={{
              background: 'linear-gradient(135deg, var(--ds-blue), var(--ds-logo-gradient-end))',
            }}
          >
            A+
          </div>
          <div>
            <div className="text-sm font-medium" style={{ color: 'var(--ds-text)' }}>
              AI Studio++ v{state.version}
            </div>
            <div className="text-[11px]" style={{ color: 'var(--ds-text-tertiary)' }}>
              {t('sidepanel.settings.aboutTagline')}
            </div>
          </div>
        </div>
        <div
          className="text-[11px] leading-relaxed mt-2 pt-2 border-t"
          style={{ color: 'var(--ds-text-tertiary)', borderColor: 'var(--ds-border)' }}
        >
          Adapted and rebuilt for Google AI Studio from the open-source{' '}
          <a
            href="https://github.com/zhu1090093659/deepseek-pp"
            target="_blank"
            rel="noopener noreferrer"
            className="underline hover:opacity-80"
            style={{ color: 'var(--ds-text-secondary)' }}
          >
            DeepSeek++
          </a>{' '}
          project (Apache-2.0).
        </div>
      </SettingsSection>
    </div>
  );
}
