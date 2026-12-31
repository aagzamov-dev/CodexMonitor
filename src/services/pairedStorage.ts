export function pairedPrefix(scope: string, environmentId: string) {
  const key = (scope === "legacy" || scope.startsWith("legacy-")) ? environmentId : `account:${encodeURIComponent(scope)}:${encodeURIComponent(environmentId)}`;
  return `codexmonitor.paired.${key}.`;
}
