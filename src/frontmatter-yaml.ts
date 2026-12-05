import { Buffer } from 'node:buffer';
import {
  binaryTag,
  boolCoreTag,
  constructFromEvents,
  defineMappingTag,
  EVENT_SCALAR,
  floatYaml11Tag,
  intYaml11Tag,
  legacyMapTag,
  load,
  NOT_RESOLVED,
  parseEvents,
  setTag,
  timestampTag,
  YAMLException,
  YAML11_SCHEMA
} from 'js-yaml';

const decimalFloat = /^(?:[-+]?(?:0|[1-9][0-9_]*)(?:\.[0-9_]*)?|\.[0-9_]+)(?:[eE][-+]?[0-9]+)?$/;
const sexagesimalFloat = /^[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*$/;
const specialFloat = /^(?:[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;
const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/;
const timestamp = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[Tt]|[ \t]+)(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d*))?(?:[ \t]*(?:Z|([+-])(\d{1,2})(?::(\d{2}))?))?$/;

function resolveTimestamp(source: string): Date | typeof NOT_RESOLVED {
  const match = dateOnly.exec(source) ?? timestamp.exec(source);
  if (!match) return NOT_RESOLVED;

  const [, year, month, day, hour = '0', minute = '0', second = '0', fraction = '',
    offsetSign, offsetHour = '0', offsetMinute = '0'] = match;
  const offset = (offsetSign === '-' ? -1 : 1) * (Number(offsetHour) * 60 + Number(offsetMinute));
  const millis = Number(fraction.slice(0, 3).padEnd(3, '0'));
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day),
    Number(hour), Number(minute) - offset, Number(second), millis));
}

function parseSexagesimalFloat(source: string): number {
  const sign = source.startsWith('-') ? -1 : 1;
  const parts = source.replace(/^[+-]/, '').replaceAll('_', '').split(':');
  let value = 0;
  let place = 1;
  for (const part of parts.reverse()) {
    value += Number.parseFloat(part) * place;
    place *= 60;
  }
  return sign * value;
}

// The old safe loader combined YAML 1.1 tags with its own scalar rules.
// Keep those values stable when an existing site's documents are reindexed.
const frontmatterSchema = YAML11_SCHEMA.withTags(
  boolCoreTag,
  legacyMapTag,
  { ...timestampTag, resolve: resolveTimestamp },
  {
    ...intYaml11Tag,
    resolve(source, explicit, tagName) {
      if (source.endsWith('_') || /^[-+]?0[0-9_]*:/.test(source)) return NOT_RESOLVED;
      return intYaml11Tag.resolve(source, explicit, tagName);
    }
  },
  {
    ...floatYaml11Tag,
    resolve(source, explicit, tagName) {
      if (source.endsWith('_')) return NOT_RESOLVED;
      if (decimalFloat.test(source)) return Number.parseFloat(source.replaceAll('_', ''));
      if (sexagesimalFloat.test(source)) return parseSexagesimalFloat(source);
      if (specialFloat.test(source)) return floatYaml11Tag.resolve(source, explicit, tagName);
      return NOT_RESOLVED;
    }
  },
  {
    ...binaryTag,
    resolve(source, explicit, tagName) {
      // The old loader emitted a zero-filled chunk for an empty binary scalar.
      if (source === '') return Buffer.alloc(3);
      const bytes = binaryTag.resolve(source, explicit, tagName);
      return bytes === NOT_RESOLVED ? NOT_RESOLVED : Buffer.from(bytes);
    }
  },
  defineMappingTag(setTag.tagName, {
    ...legacyMapTag,
    finalize(values) {
      if (Object.values(values).some(value => value !== null)) throw new Error('cannot resolve a set item');
      return values;
    }
  })
);

function parseWithIndentedClosers(input: string, error: YAMLException): unknown {
  // Split on YAML line breaks so Unicode separators inside quoted text stay literal.
  const lines = input.split(/(\r\n|\r|\n)/);
  const closers: number[] = [];
  let offset = 0;
  let indentation = 1;
  let added = 0;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (/^[\]}]/.test(line)) {
      added += indentation;
      // Bound the retry's added text to the size of the original input.
      if (added > input.length) throw error;
      closers.push(offset + indentation);
      lines[index] = ' '.repeat(indentation) + line;
    } else {
      const content = /^( *)[^ \t#\r\n]/.exec(line);
      if (content) indentation = content[1].length + 1;
    }
    offset += lines[index].length;
  }

  const source = lines.join('');
  const events = parseEvents(source, {});
  let closer = 0;
  for (const event of events) {
    if (event.type !== EVENT_SCALAR) continue;
    while (closer < closers.length && closers[closer] < event.valueStart) closer++;
    // An apparent closer might actually become block or quoted scalar text.
    if (closer < closers.length && closers[closer] < event.valueEnd) throw error;
  }

  const documents = constructFromEvents(events, { source, schema: frontmatterSchema });
  if (documents.length !== 1) throw error;
  return documents[0];
}

export function parseYaml(input: string): unknown {
  try {
    return load(input, { schema: frontmatterSchema });
  } catch (error) {
    if (!(error instanceof YAMLException) || error.reason !== 'deficient indentation' ||
        error.mark?.column !== 0 || !']}'.includes(input[error.mark.position])) {
      throw error;
    }
    // The old loader accepted flow collections with a flush-left closing delimiter.
    // Retry once with these delimiters indented, using the same schema and limits.
    return parseWithIndentedClosers(input, error);
  }
}
