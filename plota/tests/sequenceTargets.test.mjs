/**
 * SEQ-QUALITY-3: the fallback sequence text reader picks the right target.
 *
 * Reported 2026-10-22: `sequenceSteps` (the no-model sequence reader behind
 * the copilot and the MCP's `diagram_from_text` sequence op) sent messages to
 * the wrong participant. Reproduced, one line per message:
 *   "Auth queries DB"                         → Auth → Client (the last sender)
 *   "Server replies to the Browser with a session" → a participant "Browser with a session"
 *   "The token is issued by the Auth service" → Browser → "System"
 *   "It queries the DB"                       → a participant "It"
 *   "Client calls the API"                    → Client → "System"
 * Each phrasing below names its two parties; the reader must find them.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { sequenceSteps } from '../src/ai/modes.ts';

const pairs = (text) => sequenceSteps(text).messages.map((m) => `${m.from} > ${m.to}`);

const CASES = [
  ['a direct object names the target',
    'Client sends login to Auth\nAuth queries DB\nDB returns user to Auth\nAuth replies token to Client',
    ['Client > Auth', 'Auth > DB', 'DB > Auth', 'Auth > Client']],
  ['"replies to X with Y": the target is X, not "X with Y"',
    'Browser sends the credentials to the Server\nServer replies to the Browser with a session',
    ['Browser > Server', 'Server > Browser']],
  ['"sends X to Y": X is the payload, Y the target',
    'The browser sends the login form with the user\'s credentials to the server\nThe server sends the browser a session cookie',
    ['Browser > Server', 'Server > Browser']],
  ['passive voice: "X is queried by Y" is Y → X',
    'The API calls the DB\nThe cache is queried by the API\nThe token is issued to the API by the Auth service',
    ['API > DB', 'API > Cache', 'Auth service > API']],
  ['pronouns: "it" is the party the last message reached',
    'Client calls the API\nIt queries the DB\nIt returns the rows\nAPI responds to the Client',
    ['Client > API', 'API > DB', 'DB > API', 'API > Client']],
  ['"receives X from Y" is Y → X; "gets X from Y" is a call to Y',
    'The app requests a token from Auth\nThe app receives the token from Auth\nThe app gets the profile from the API',
    ['App > Auth', 'Auth > App', 'App > API']],
  ['a reply with no target goes back to its caller',
    'The user opens the page\nThe page calls the API\nThe API calls the DB\nThe DB returns the rows\nThe API returns the items\nThe page shows the list to the user',
    ['User > Page', 'Page > API', 'API > DB', 'DB > API', 'API > Page', 'Page > User']],
];

for (const [what, text, want] of CASES) {
  test(what, () => assert.deepEqual(pairs(text), want));
}

test('participants are the parties named, in first-mention order, never a pronoun or a payload', () => {
  const { actors } = sequenceSteps('Client calls the API\nIt queries the DB\nIt returns the rows\nAPI responds to the Client');
  assert.deepEqual(actors, ['Client', 'API', 'DB']);
});
