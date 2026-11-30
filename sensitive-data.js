/* Local English entity recognition plus rules for structured sensitive fields. */
const sensitiveRules = [
  ['Email', /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9-]+(?:\.[A-Z0-9-]+)+/gi],
  ['US SSN', /(?<!\d)(?!000|666|9\d\d)\d{3}[- ](?!00)\d{2}[- ](?!0000)\d{4}(?!\d)/g],
  ['Canadian SIN', /(?<!\d)\d{3}[ -]\d{3}[ -]\d{3}(?!\d)/g, null, passesLuhn],
  ['ID number', /\b(?:passport|drivers?['’]? licen[cs]e|national id|employee id|student id|tax id|social (?:security|insurance)(?: number)?|ssn|sin)\s*(?:(?:no\.?|number|id)\s*)?(?:[:#=]\s*|[ \t]+)([A-Z0-9][A-Z0-9-]{3,19})(?![A-Z0-9-])/gi, 1, value => /\d/.test(value)],
  ['Account number', /\b(?:bank[ \t]+)?(?:account|routing)[ \t]*(?:(?:number|no\.?)\s*)?[:#=]\s*([A-Z0-9][A-Z0-9-]{4,23})(?![A-Z0-9-])/gi, 1, value => /\d/.test(value)],
  ['Date of birth', /\b(?:date of birth|birth date|dob)\s*[:=]?\s*((?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|[A-Z]{3,9}[ \t]+\d{1,2},?[ \t]+\d{4}))(?!\d)/gi, 1],
  ['Payment card', /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g, null, passesLuhn],
  ['Phone', /(?<![\d(])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?:\s*(?:ext\.?|x)\s*\d{1,6})?(?!\d)/gi],
  ['Phone', /(?<!\d)\+\d{1,3}(?:[ .-]\(?\d{2,5}\)?){2,4}(?!\d)/g, null, value => {
    const digits = value.replace(/\D/g, '');
    return digits.length >= 8 && digits.length <= 15;
  }],
  ['Street address', /\b\d{1,6}[ \t]+(?:[A-Z0-9][\w.'’-]*[ \t]+){1,5}(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Court|Ct|Way|Place|Pl|Terrace|Trail)\b\.?(?:[ \t]+(?:Unit|Suite|Apt\.?)\s+[\w-]+)?/gi]
];

function passesLuhn(value) {
  const digits = value.replace(/\D/g, '');
  if (/^(\d)\1+$/.test(digits)) return false;
  let total = 0;
  for (let index = digits.length - 1; index >= 0; index--) {
    const digit = Number(digits[index]) * ((digits.length - index) % 2 ? 1 : 2);
    total += digit > 9 ? digit - 9 : digit;
  }
  return total % 10 === 0;
}

function detectSensitiveRanges(text) {
  const ranges = [];
  function add(start, end, label) {
    if (start >= end || ranges.some(range => start < range.end && end > range.start)) return;
    ranges.push({ start, end, suggestion: { label } });
  }

  for (const [label, pattern, capture, validate] of sensitiveRules) {
    for (const match of text.matchAll(pattern)) {
      const value = capture ? match[capture] : match[0];
      if (validate && !validate(value)) continue;
      const start = match.index + (capture ? match[0].lastIndexOf(value) : 0);
      add(start, start + value.length, label);
    }
  }

  const people = window.nlp(text).compute('offset').people().json({ offset: true });
  for (const { offset } of people) {
    if (!offset) continue;
    const candidate = text.slice(offset.start, offset.start + offset.length);
    const name = candidate.replace(/[^\p{L}\p{M}]+$/u, '');
    add(offset.start, offset.start + name.length, 'Name');
  }
  return ranges.sort((a, b) => a.start - b.start);
}
