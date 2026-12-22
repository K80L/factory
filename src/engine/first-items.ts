// Guidance for a project proposer while no item of the project has merged yet.
export function firstItemsSection(items: { status: string }[], test: string | null): string {
  if (items.some((i) => i.status === 'done')) return '';
  const command = test !== null ? `\`${test}\`` : "the project's own test command";
  return [
    '# First items for this project',
    '- The item must be small: at most 150 lines of change and at most 2 source files.',
    '- It must be self-contained: no new database tables, no new services, no cross-package change.',
    `- Its contract must name the command the builder runs to check it: ${command}.`,
    '- It must add one visible behavior only, such as one function, one endpoint or one command.',
  ].join('\n');
}
