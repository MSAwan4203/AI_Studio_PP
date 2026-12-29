const FALLBACK_ROW_KEYS = [1, 2, 3] as const;

export default function RouteFallback() {
  return (
    <div className="p-4 space-y-2" aria-hidden="true">
      {FALLBACK_ROW_KEYS.map((rowKey) => (
        <div key={rowKey} className="ds-surface-panel p-3 space-y-2">
          <div className="ds-skeleton rounded h-3" style={{ width: '60%' }} />
          <div className="ds-skeleton rounded h-2.5" style={{ width: '85%' }} />
        </div>
      ))}
    </div>
  );
}
