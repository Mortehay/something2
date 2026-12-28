// GET /api/{tile,entity}-jobs/:jobId take the id from the URL, so its shape is checked first.
const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { app } = require('../src/index.js');

for (const kind of ['tile', 'entity']) {
  test(`GET /api/${kind}-jobs/:jobId rejects a path-traversal id`, async () => {
    const res = await request(app).get(`/api/${kind}-jobs/..%2Fcapability`);
    assert.equal(res.status, 400);
    assert.deepEqual(res.body, { error: 'invalid job id' });
  });
}
