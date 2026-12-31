// Invented, neutral data: boxes (with a status group), items (some with two sides), labels and settings.
export const t = n => new Date(Date.UTC(2026, 0, 1, 0, 0, 0, n)).toISOString();
export const NOW = t(10_000_000);
export const ZERO = '1970-01-01T00:00:00.000Z';

export const manifest = {
  app: 'demo-app',
  schemaVersion: 1,
  collections: {
    boxes: {
      groups: { status: { time: 'statusUpdatedAt', fields: ['status', 'closedDate'] } },
    },
    items: {
      groups: {
        from: { time: 'fromUpdatedAt', fields: ['fromStatus', 'fromDate'] },
        to: { time: 'toUpdatedAt', fields: ['toStatus', 'toDate'] },
      },
      validate: r => (r.total !== undefined && !Number.isSafeInteger(r.total) ? ['total must be a whole number'] : []),
    },
    labels: {},
  },
  singletons: { settings: {} },
  references: [
    { from: 'items', to: 'boxes', ids: r => [r.boxId] },
    { from: 'items', to: 'labels', ids: r => (r.parts ?? []).map(p => p.labelId) },
    { from: 'labels', to: 'labels', ids: r => [r.parentId] },
  ],
};

export const data = (over = {}) => ({
  app: 'demo-app', fileId: 'file-1', schemaVersion: 1, boxes: [], items: [], labels: [], ...over,
});

export const rec = (id, time = 1, over = {}) => ({ id, createdAt: t(0), updatedAt: t(time), ...over });
