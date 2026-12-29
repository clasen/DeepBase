// Step kinds and comparisons, as read by engine/query.blood.
const WHERE = 0;
const ORDER_BY = 1;
const SKIP = 2;
const TAKE = 3;
const COMPARISONS = {
  '=': 0, '==': 0, in: 0, '!=': 1, '<>': 1, '>': 2, '>=': 3, '<': 4, '<=': 5,
};

function isScalar(value) {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);
}

function encodeStep(step) {
  switch (step.type) {
    case 'where': {
      const values = step.operator === 'in' ? step.value : [step.value];
      return values.every(isScalar) ? [WHERE, COMPARISONS[step.operator], step.field, values] : null;
    }
    case 'orderBy': return [ORDER_BY, step.direction === 'desc' ? 1 : 0, step.field, []];
    case 'skip': return [SKIP, step.count, [], []];
    case 'take': return [TAKE, step.count, [], []];
    default: return null;
  }
}

/**
 * Split query steps into the leading ones the engine runs and the rest.
 * @param {object[]} steps - Query descriptor steps
 * @returns {{native: string, rest: object[]}} Encoded steps, and those left for evaluateQuery()
 */
export function splitQuery(steps) {
  const native = [];
  for (const step of steps) {
    const encoded = encodeStep(step);
    if (encoded === null) break;
    native.push(encoded);
  }
  return { native: JSON.stringify(native), rest: steps.slice(native.length) };
}
