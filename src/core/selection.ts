export function resolveActive<Id extends string>(
  agentsSetting: readonly string[], registryIds: readonly Id[], detected: ReadonlySet<Id>,
): Id[] {
  const auto = agentsSetting.includes('auto');
  return [...new Set(registryIds)].filter((id) => auto ? detected.has(id) : agentsSetting.includes(id));
}
