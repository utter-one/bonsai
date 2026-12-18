import { sql, SQL, eq, gte, gt, lte, lt, AnyColumn } from 'drizzle-orm';
import type { ErasureColumnPredicate, ErasureJsonbPredicate } from '../http/contracts/audit';
import { convertToDateIfIsoString } from './queryBuilder';

/**
 * Thrown when an erasure predicate cannot be compiled to SQL.
 * Fails closed (unlike the read-side filter builder, which drops unknown
 * fields) — a typo must never silently widen a destructive DELETE predicate.
 */
export class ErasurePredicateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ErasurePredicateError';
  }
}

export type ErasureTypedColumns = Record<string, AnyColumn>;
export type ErasureJsonbColumns = Record<string, AnyColumn>;

// Identifier-only segments (max 3) cannot break the Postgres text[]
// array-literal syntax and block prototype-pollution keys.
const JSONB_PATH_REGEX = /^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+){0,2}$/;
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

function validateJsonbPath(field: string, path: string): string[] {
  if (!JSONB_PATH_REGEX.test(path)) {
    throw new ErasurePredicateError(
      `Invalid JSONB path "${path}" for field "${field}": must be 1-3 dot-separated identifier segments (letters, digits, underscore)`
    );
  }
  const segments = path.split('.');
  for (const segment of segments) {
    if (FORBIDDEN_PATH_SEGMENTS.has(segment)) {
      throw new ErasurePredicateError(`Forbidden JSONB path segment "${segment}" in field "${field}"`);
    }
  }
  return segments;
}

/**
 * Compiles one erasure predicate to a WHERE condition. JSONB values are
 * extracted as text with `#>>`; path and value are always bound parameters.
 *
 * @throws {ErasurePredicateError} on unknown fields, invalid paths, or
 *         unsupported operators — never returns null (fail closed).
 */
export function buildErasurePredicateCondition(
  predicate: ErasureColumnPredicate | ErasureJsonbPredicate,
  typedColumns: ErasureTypedColumns,
  jsonbColumns: ErasureJsonbColumns
): SQL {
  if ('path' in predicate) {
    const jsonbPredicate = predicate as ErasureJsonbPredicate;
    const column = jsonbColumns[jsonbPredicate.field];
    if (!column) {
      throw new ErasurePredicateError(`Unknown JSONB erasure field: "${jsonbPredicate.field}"`);
    }
    const segments = validateJsonbPath(jsonbPredicate.field, jsonbPredicate.path);
    const pathText = `{${segments.join(',')}}`;
    const extracted = sql`(${column} #>> ${pathText}::text[])`;

    switch (jsonbPredicate.op) {
      case 'eq':
        return sql`${extracted} = ${jsonbPredicate.value}`;
      case 'like':
        return sql`${extracted} LIKE ${jsonbPredicate.value}`;
      default:
        throw new ErasurePredicateError(`Unsupported JSONB erasure operator: "${(jsonbPredicate as any).op}"`);
    }
  }

  const columnPredicate = predicate as ErasureColumnPredicate;
  const column = typedColumns[columnPredicate.field];
  if (!column) {
    throw new ErasurePredicateError(`Unknown typed erasure field: "${columnPredicate.field}"`);
  }

  if ('op' in columnPredicate) {
    const value = convertToDateIfIsoString(columnPredicate.value);
    switch (columnPredicate.op) {
      case 'eq':
        return eq(column, value as any);
      case 'gt':
        return gt(column, value as any);
      case 'gte':
        return gte(column, value as any);
      case 'lt':
        return lt(column, value as any);
      case 'lte':
        return lte(column, value as any);
      default:
        throw new ErasurePredicateError(`Unsupported erasure operator: "${(columnPredicate as any).op}"`);
    }
  }

  return eq(column, convertToDateIfIsoString(columnPredicate.value) as any);
}

/**
 * Compiles an AND-combined predicate list into a single SQL condition.
 * An empty condition set must never reach a DELETE (full-table wipe).
 */
export function buildErasureCondition(
  predicates: Array<ErasureColumnPredicate | ErasureJsonbPredicate>,
  typedColumns: ErasureTypedColumns,
  jsonbColumns: ErasureJsonbColumns
): SQL {
  if (!predicates || predicates.length === 0) {
    throw new ErasurePredicateError('Erasure requires at least one predicate');
  }
  const conditions = predicates.map((predicate) =>
    buildErasurePredicateCondition(predicate, typedColumns, jsonbColumns)
  );
  if (conditions.length === 0) {
    throw new ErasurePredicateError('Erasure predicate compilation produced no conditions');
  }
  return sql.join(conditions, sql` AND `);
}
