// Builder-prompt block: explains that planted bugs cover whole changed files.
export const PLANTED_HEADING = '# Planted bugs: every file you change is tested in full';

const RETRY_HEADING = '# Your previous attempt was rejected\n';

export function plantedBugsBlock(minKillRate: number = 0.7): string {
  const pct = `${Math.round(minKillRate * 100)}%`;
  return [
    PLANTED_HEADING,
    '',
    'After your build, the factory plants small bugs (flipped operators, changed numbers, strings and booleans) anywhere in every non-test source file your job added or changed. This includes lines you did not touch.',
    `If the hidden checks catch fewer than ${pct} of those bugs, the job is parked.`,
    '',
    'So:',
    '- Put new code in new files.',
    '- Change existing source files only where the contract requires it, and change them minimally.',
    '- Do not refactor, move or re-export existing code.',
    '- Do not edit an existing file just to reuse a helper. Copy a small helper into your new file instead.',
    '- Make sure your own tests exercise every branch and boundary of the code you write.',
  ].join('\n');
}

export function withPlantedBugs(prompt: string, block: string): string {
  if (block === '') return prompt;
  const at = prompt.indexOf(RETRY_HEADING);
  if (at >= 0) return prompt.slice(0, at) + block + '\n\n' + prompt.slice(at);
  return prompt.replace(/\s+$/, '') + '\n\n' + block + '\n';
}
