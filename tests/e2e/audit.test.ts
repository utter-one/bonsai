import { describe, it, beforeEach } from 'mocha';
import { expect } from 'chai';
import { authed, unauthed, resetDatabase } from '../utils';
import { createProjectWithAgent } from '../fixtures';
import request from 'supertest';

describe('Audit API', () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  describe('list', () => {
    it('returns empty list', async () => {
      const res = await authed().get('/api/audit-logs');
      expect(res.status).to.equal(200);
      expect(res.body.items).to.be.an('array').that.is.empty;
      expect(res.body.total).to.equal(0);
    });

    it('returns audit logs after entity creation', async () => {
      const fix = await createProjectWithAgent();
      await authed().post(`/api/projects/${fix.projectId}/agents`).send({
        name: 'Test Agent',
        prompt: 'You are a test agent.',
      });
      const res = await authed().get('/api/audit-logs');
      expect(res.status).to.equal(200);
      expect(res.body.items).to.have.length.greaterThanOrEqual(1);
    });

    it('filters by entityType', async () => {
      const fix = await createProjectWithAgent();
      await authed().post(`/api/projects/${fix.projectId}/agents`).send({
        name: 'Agent A',
        prompt: 'You are a test agent.',
      });
      const res = await authed().get('/api/audit-logs?filters[entityType]=agent');
      expect(res.status).to.equal(200);
      expect(res.body.items).to.have.length.greaterThanOrEqual(1);
    });

    it('filters by action', async () => {
      const fix = await createProjectWithAgent();
      await authed().post(`/api/projects/${fix.projectId}/agents`).send({
        name: 'Agent A',
        prompt: 'You are a test agent.',
      });
      const res = await authed().get('/api/audit-logs?filters[action]=CREATE');
      expect(res.status).to.equal(200);
      expect(res.body.items).to.have.length.greaterThanOrEqual(1);
    });

    it('respects offset/limit', async () => {
      const fix = await createProjectWithAgent();
      for (let i = 0; i < 3; i++) {
        await authed().post(`/api/projects/${fix.projectId}/agents`).send({
          name: `Agent ${i}`,
          prompt: 'You are a test agent.',
        });
      }
      const res = await authed().get('/api/audit-logs?offset=0&limit=1');
      expect(res.body.items).to.have.length(1);
    });

    it('searches by text', async () => {
      const fix = await createProjectWithAgent();
      await authed().post(`/api/projects/${fix.projectId}/agents`).send({
        name: 'Searchable Agent',
        prompt: 'You are a test agent.',
      });
      const res = await authed().get('/api/audit-logs?textSearch=CREATE');
      expect(res.status).to.equal(200);
      expect(res.body.items).to.have.length.greaterThanOrEqual(1);
    });
  });

  describe('erasure', () => {
    /** Creates a user (generating audit rows) and returns the project + user fixtures. */
    async function createUserWithAuditTrail(userId = 'gdpr-user-1', email = 'gdpr-user@example.com') {
      const fix = await createProjectWithAgent();
      const createRes = await authed().post(`/api/projects/${fix.projectId}/users`).send({
        id: userId,
        profile: { name: 'GDPR Test', email },
      });
      expect(createRes.status).to.equal(201);
      return { ...fix, userId, email };
    }

    async function countUserAuditRows(projectId: string, userId: string): Promise<number> {
      const res = await authed().get(`/api/audit-logs?filters[entityType]=user&filters[entityId]=${userId}&filters[projectId]=${projectId}`);
      expect(res.status).to.equal(200);
      return res.body.total;
    }

    it('rejects unauthenticated requests (401)', async () => {
      const res = await unauthed()
        .delete('/api/audit-logs')
        .send({ predicates: [{ field: 'entityType', value: 'user' }] });
      expect(res.status).to.equal(401);
    });

    it('rejects operators without audit:erasure permission (403)', async () => {
      await authed().post('/api/operators').send({
        id: 'viewer-op@example.com',
        name: 'Viewer Operator',
        roles: ['viewer'],
        password: 'password123',
      });
      const login = await unauthed().post('/api/auth/login').send({ id: 'viewer-op@example.com', password: 'password123' });
      expect(login.status).to.equal(200);

      const app = (globalThis as any).__TEST_APP__;
      const res = await request(app)
        .delete('/api/audit-logs')
        .set('Authorization', `Bearer ${login.body.accessToken}`)
        .send({ predicates: [{ field: 'entityType', value: 'user' }] });
      expect(res.status).to.equal(403);
    });

    it('rejects empty predicates (400)', async () => {
      const res = await authed().delete('/api/audit-logs').send({ predicates: [] });
      expect(res.status).to.equal(400);
    });

    it('rejects unknown predicate fields (400)', async () => {
      const res = await authed().delete('/api/audit-logs').send({
        predicates: [{ field: 'bogusField', value: 'x' }],
      });
      expect(res.status).to.equal(400);
    });

    it('rejects JSONB-only predicates without a typed anchor (400)', async () => {
      const res = await authed().delete('/api/audit-logs').send({
        predicates: [{ field: 'oldEntity', path: 'profile.email', op: 'eq', value: 'x@y.com' }],
      });
      expect(res.status).to.equal(400);
    });

    it('rejects invalid JSONB paths (400)', async () => {
      const fix = await createProjectWithAgent();
      const tooDeep = await authed().delete('/api/audit-logs').send({
        predicates: [
          { field: 'entityType', value: 'user' },
          { field: 'oldEntity', path: 'a.b.c.d', op: 'eq', value: 'x' },
        ],
      });
      expect(tooDeep.status).to.equal(400);

      const badChars = await authed().delete('/api/audit-logs').send({
        predicates: [
          { field: 'entityType', value: 'user' },
          { field: 'oldEntity', path: "profile.email'); DROP TABLE audit_logs; --", op: 'eq', value: 'x' },
        ],
      });
      expect(badChars.status).to.equal(400);
    });

    it('counts without deleting on dryRun', async () => {
      const fix = await createUserWithAuditTrail();
      const before = await countUserAuditRows(fix.projectId, fix.userId);
      expect(before).to.be.greaterThan(0);

      const res = await authed().delete('/api/audit-logs').send({
        predicates: [{ field: 'entityType', value: 'user' }, { field: 'entityId', value: fix.userId }],
        dryRun: true,
      });
      expect(res.status).to.equal(200);
      expect(res.body).to.deep.equal({ deleted: before, dryRun: true });

      const after = await countUserAuditRows(fix.projectId, fix.userId);
      expect(after).to.equal(before);
      const tombstones = await authed().get('/api/audit-logs?filters[action]=AUDIT_ERASURE');
      expect(tombstones.body.total).to.equal(0);
    });

    it('erases matching rows and writes a value-hashed tombstone', async () => {
      const fix = await createUserWithAuditTrail('gdpr-user-2', 'erase-me@example.com');
      const before = await countUserAuditRows(fix.projectId, fix.userId);
      expect(before).to.be.greaterThan(0);

      const res = await authed().delete('/api/audit-logs').send({
        predicates: [{ field: 'entityType', value: 'user' }, { field: 'entityId', value: fix.userId }],
        reason: 'GDPR erasure test',
      });
      expect(res.status).to.equal(200);
      expect(res.body).to.deep.equal({ deleted: before, dryRun: false });

      const after = await countUserAuditRows(fix.projectId, fix.userId);
      expect(after).to.equal(0);

      // Tombstone written with hashed values — plaintext email must not appear anywhere
      const tombstones = await authed().get('/api/audit-logs?filters[action]=AUDIT_ERASURE');
      expect(tombstones.body.total).to.equal(1);
      const tombstone = tombstones.body.items[0];
      expect(tombstone.oldEntity.matchCount).to.equal(before);
      expect(tombstone.oldEntity.reason).to.equal('GDPR erasure test');
      expect(tombstone.entityType).to.equal('audit_log');
      const serialized = JSON.stringify(tombstone);
      expect(serialized).to.not.contain('erase-me@example.com');
      expect(serialized).to.not.contain('gdpr-user-2');
      expect(serialized).to.contain('[redacted:');
      // entityType is schema vocabulary — kept plaintext for readability
      const typedPredicate = tombstone.oldEntity.predicates.find((p: any) => p.field === 'entityType');
      expect(typedPredicate.value).to.equal('user');
    });

    it('is idempotent — replaying an erasure deletes nothing and writes no second tombstone', async () => {
      const fix = await createUserWithAuditTrail('gdpr-user-3');
      const predicates = [{ field: 'entityType', value: 'user' }, { field: 'entityId', value: fix.userId }];

      const first = await authed().delete('/api/audit-logs').send({ predicates });
      expect(first.status).to.equal(200);
      expect(first.body.deleted).to.be.greaterThan(0);

      const second = await authed().delete('/api/audit-logs').send({ predicates });
      expect(second.status).to.equal(200);
      expect(second.body).to.deep.equal({ deleted: 0, dryRun: false });

      const tombstones = await authed().get('/api/audit-logs?filters[action]=AUDIT_ERASURE');
      expect(tombstones.body.total).to.equal(1);
    });

    it('stamps project-scoped erasure tombstones with the predicate projectId', async () => {
      const fix = await createUserWithAuditTrail('gdpr-user-7');

      const res = await authed().delete('/api/audit-logs').send({
        predicates: [
          { field: 'entityType', value: 'user' },
          { field: 'entityId', value: fix.userId },
          { field: 'projectId', value: fix.projectId },
        ],
      });
      expect(res.status).to.equal(200);
      expect(res.body.deleted).to.be.greaterThan(0);

      // Tombstone carries the projectId so project-scoped audit views can surface it
      const tombstones = await authed().get('/api/audit-logs?filters[action]=AUDIT_ERASURE');
      expect(tombstones.body.total).to.equal(1);
      const tombstone = tombstones.body.items[0];
      expect(tombstone.projectId).to.equal(fix.projectId);
      // projectId is structural, not person-identifying — stays plaintext in the predicate list
      const projectIdPredicate = tombstone.oldEntity.predicates.find((p: any) => p.field === 'projectId');
      expect(projectIdPredicate.value).to.equal(fix.projectId);
      // Person-identifying values remain hashed
      const serialized = JSON.stringify(tombstone);
      expect(serialized).to.not.contain('gdpr-user-7');
      expect(serialized).to.contain('[redacted:');
    });

    it('leaves global erasure tombstones with a null projectId', async () => {
      const fix = await createUserWithAuditTrail('gdpr-user-8');

      const res = await authed().delete('/api/audit-logs').send({
        predicates: [{ field: 'entityType', value: 'user' }, { field: 'entityId', value: fix.userId }],
      });
      expect(res.status).to.equal(200);

      const tombstones = await authed().get('/api/audit-logs?filters[action]=AUDIT_ERASURE');
      expect(tombstones.body.total).to.equal(1);
      expect(tombstones.body.items[0].projectId).to.be.null;
    });

    it('aborts with 409 on expectedCount drift and deletes nothing', async () => {
      const fix = await createUserWithAuditTrail('gdpr-user-4');
      const predicates = [{ field: 'entityType', value: 'user' }, { field: 'entityId', value: fix.userId }];
      const before = await countUserAuditRows(fix.projectId, fix.userId);

      const res = await authed().delete('/api/audit-logs').send({
        predicates,
        expectedCount: before + 1,
      });
      expect(res.status).to.equal(409);

      const after = await countUserAuditRows(fix.projectId, fix.userId);
      expect(after).to.equal(before);

      const ok = await authed().delete('/api/audit-logs').send({ predicates, expectedCount: before });
      expect(ok.status).to.equal(200);
      expect(ok.body.deleted).to.equal(before);
    });

    it('matches JSONB nested paths with a typed anchor', async () => {
      const fix = await createUserWithAuditTrail('gdpr-user-5', 'jsonb-match@example.com');

      const res = await authed().delete('/api/audit-logs').send({
        predicates: [
          { field: 'entityType', value: 'user' },
          { field: 'entityId', value: fix.userId },
          { field: 'newEntity', path: 'profile.email', op: 'eq', value: 'jsonb-match@example.com' },
        ],
      });
      expect(res.status).to.equal(200);
      expect(res.body.deleted).to.be.greaterThan(0);

      const after = await countUserAuditRows(fix.projectId, fix.userId);
      expect(after).to.equal(0);
    });

    it('preserves operator attribution rows when erasing user data', async () => {
      const fix = await createUserWithAuditTrail('gdpr-user-6');
      // Operator-action rows (e.g. agent CREATE) carry userId = operator id, not the end user
      await authed().post(`/api/projects/${fix.projectId}/agents`).send({
        name: 'Attribution Agent',
        prompt: 'You are a test agent.',
      });
      const agentRowsBefore = await authed().get('/api/audit-logs?filters[entityType]=agent');
      expect(agentRowsBefore.body.total).to.be.greaterThan(0);

      await authed().delete('/api/audit-logs').send({
        predicates: [{ field: 'entityType', value: 'user' }, { field: 'entityId', value: fix.userId }],
      });

      const agentRowsAfter = await authed().get('/api/audit-logs?filters[entityType]=agent');
      expect(agentRowsAfter.body.total).to.equal(agentRowsBefore.body.total);
    });
  });
});
