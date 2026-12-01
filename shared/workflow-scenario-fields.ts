export const workflowScenarioOutputPathPattern = /^[^\s.]+(?:\.[^\s.]+)*$/;
export const workflowScenarioFieldLimits = {
  outputPath: 200,
  expectedText: 1000,
  outcome: 120,
  count: 100000,
} as const;
