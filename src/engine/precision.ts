/** The block, as a prompt section, only when the size guide is in the prompt. */
export function precisionAfterSizeGuide(sizeText: string): string {
  return sizeText.includes('# How big a contract can be') ? `\n\n${precisionBlock()}` : '';
}

// Reminder for the proposer: contracts must pin down output details.
export function precisionBlock(): string {
  return [
    '# Make the contract precise',
    '- When a contract orders rows, name the exact field to sort by, the direction, and the tie-break field.',
    '- When a contract says "the same fields/measures as X", list those fields by name instead.',
    '- When a contract adds a Markdown section or JSON key, give its exact heading or key name and the exact names of its columns or fields.',
    '- Say how a missing or zero value is shown (for example "-", "0" or an empty string).',
    'Example of the failure: the hidden check for item 040 failed because "sorted by those measures descending" did not say which measure comes first, so the examiner and the builder chose differently.',
  ].join('\n');
}
