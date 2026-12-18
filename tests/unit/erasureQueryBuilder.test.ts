import 'reflect-metadata';
import { describe, it } from 'mocha';
import { expect } from 'chai';
import { SQL } from 'drizzle-orm';
import { buildErasureCondition, buildErasurePredicateCondition, ErasurePredicateError } from '../../src/utils/erasureQueryBuilder';
import { auditLogs } from '../../src/db/schema';
import type { ErasureColumnPredicate, ErasureJsonbPredicate } from '../../src/http/contracts/audit';

const typedColumns = {
  entityType: auditLogs.entityType,
  entityId: auditLogs.entityId,
  userId: auditLogs.userId,
  projectId: auditLogs.projectId,
  action: auditLogs.action,
  createdAt: auditLogs.createdAt,
};

const jsonbColumns = {
  oldEntity: auditLogs.oldEntity,
  newEntity: auditLogs.newEntity,
};

// Pins the compiler's fail-closed contract: anything it cannot compile safely must
// throw — a silent drop would widen a destructive DELETE toward a full-table wipe.
describe('erasure query builder', () => {
  describe('fail-closed behavior', () => {
    it('throws on an empty predicate list', () => {
      expect(() => buildErasureCondition([], typedColumns, jsonbColumns)).to.throw(ErasurePredicateError);
    });

    it('throws on an unknown typed column field', () => {
      const predicate = { field: 'bogusField', value: 'x' } as unknown as ErasureColumnPredicate;
      expect(() => buildErasurePredicateCondition(predicate, typedColumns, jsonbColumns)).to.throw(ErasurePredicateError, /Unknown typed erasure field/);
    });

    it('throws on an unknown JSONB column field', () => {
      const predicate = { field: 'bogusColumn', path: 'a', op: 'eq', value: 'x' } as unknown as ErasureJsonbPredicate;
      expect(() => buildErasurePredicateCondition(predicate, typedColumns, jsonbColumns)).to.throw(ErasurePredicateError, /Unknown JSONB erasure field/);
    });

    it('throws on unsupported JSONB operators', () => {
      const predicate = { field: 'oldEntity', path: 'profile.email', op: 'regex', value: 'x' } as unknown as ErasureJsonbPredicate;
      expect(() => buildErasurePredicateCondition(predicate, typedColumns, jsonbColumns)).to.throw(ErasurePredicateError, /Unsupported JSONB erasure operator/);
    });

    it('throws on unsupported typed-column operators', () => {
      const predicate = { field: 'createdAt', op: 'like', value: 'x' } as unknown as ErasureColumnPredicate;
      expect(() => buildErasurePredicateCondition(predicate, typedColumns, jsonbColumns)).to.throw(ErasurePredicateError, /Unsupported erasure operator/);
    });
  });

  describe('JSONB path validation', () => {
    const badPaths = [
      'a.b.c.d',                                        // more than 3 segments
      "profile.email'); DROP TABLE audit_logs; --",     // SQL injection attempt
      'profile..email',                                 // empty segment
      'profile.email ',                                 // trailing space
      '__proto__.isAdmin',                              // prototype pollution
      'constructor.name',
      'prototype.x',
      'pro file',                                       // space in segment
      'p/r/ofile',                                      // path separator character
    ];

    for (const path of badPaths) {
      it(`rejects invalid path: ${JSON.stringify(path)}`, () => {
        const predicate = { field: 'oldEntity', path, op: 'eq', value: 'x' } as unknown as ErasureJsonbPredicate;
        expect(() => buildErasurePredicateCondition(predicate, typedColumns, jsonbColumns)).to.throw(ErasurePredicateError);
      });
    }

    const goodPaths = ['email', 'profile.email', 'a.b.c'];
    for (const path of goodPaths) {
      it(`accepts valid path: ${path}`, () => {
        const predicate = { field: 'oldEntity', path, op: 'eq', value: 'x' } as ErasureJsonbPredicate;
        const condition = buildErasurePredicateCondition(predicate, typedColumns, jsonbColumns);
        expect(condition).to.be.instanceOf(SQL);
      });
    }
  });

  describe('compiled conditions', () => {
    it('compiles typed-column exact matches to SQL', () => {
      const condition = buildErasurePredicateCondition({ field: 'entityType', value: 'user' }, typedColumns, jsonbColumns);
      expect(condition).to.be.instanceOf(SQL);
    });

    it('compiles createdAt range operators to SQL', () => {
      for (const op of ['eq', 'gt', 'gte', 'lt', 'lte'] as const) {
        const condition = buildErasurePredicateCondition({ field: 'createdAt', op, value: '2024-01-01T00:00:00.000Z' }, typedColumns, jsonbColumns);
        expect(condition).to.be.instanceOf(SQL);
      }
    });

    it('compiles JSONB eq and like operators to SQL', () => {
      for (const op of ['eq', 'like'] as const) {
        const condition = buildErasurePredicateCondition({ field: 'newEntity', path: 'profile.email', op, value: 'x@y.com' }, typedColumns, jsonbColumns);
        expect(condition).to.be.instanceOf(SQL);
      }
    });

    it('AND-joins multiple predicates into a single condition', () => {
      const condition = buildErasureCondition(
        [
          { field: 'entityType', value: 'conversation' },
          { field: 'newEntity', path: 'userId', op: 'eq', value: 'user@example.com' },
          { field: 'createdAt', op: 'lt', value: '2024-01-01T00:00:00.000Z' },
        ],
        typedColumns,
        jsonbColumns
      );
      expect(condition).to.be.instanceOf(SQL);
    });
  });
});
