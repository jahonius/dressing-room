import test from 'node:test';
import assert from 'node:assert/strict';
import { ASPECTS, DEFAULT_MODEL, imageRequest, modelUrl, nearestAspect, readReply, replyError } from '../scripts/core/gemini.mjs';
import { SHAPES, maskLayer, templatePlan } from '../scripts/core/template.mjs';

test('a request goes to the model\'s generateContent address', () => {
  assert.equal(modelUrl(), `https://generativelanguage.googleapis.com/v1beta/models/${DEFAULT_MODEL}:generateContent`);
  assert.equal(modelUrl(' some-later-model '), 'https://generativelanguage.googleapis.com/v1beta/models/some-later-model:generateContent');
  assert.equal(modelUrl(''), modelUrl());
});

test('every shape a template can have is one the model draws in', () => {
  for (const [w, h] of SHAPES) assert.ok(ASPECTS.includes(`${w}:${h}`), `${w}:${h}`);
  assert.equal(SHAPES.length, ASPECTS.length);
  // So a template's shape can be sent as it is.
  const plan = templatePlan({ width: 2304, height: 4096 });
  assert.equal(plan.shape, '9:16');
  assert.equal(nearestAspect(plan.width, plan.height), '9:16');
  assert.equal(nearestAspect(1000, 1000), '1:1');
  assert.equal(nearestAspect(900, 1300), '2:3');
  assert.equal(nearestAspect(4000, 500), '8:1');
});

test('a request holds the words, the pictures and how the answer should look', () => {
  const body = imageRequest({ prompt: 'add a cloak', images: [{ mime: 'image/png', data: 'QUJD' }], aspect: '9:16', size: '2K' });
  assert.deepEqual(body, {
    contents: [{ parts: [{ text: 'add a cloak' }, { inline_data: { mime_type: 'image/png', data: 'QUJD' } }] }],
    generationConfig: { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { imageSize: '2K', aspectRatio: '9:16', background: 'TRANSPARENT' } }
  });
  // A shape or size the model does not have is left out or put right, not sent to be refused.
  const loose = imageRequest({ prompt: 'x', aspect: '7:5', size: 'huge', transparent: false });
  assert.deepEqual(loose.generationConfig.imageConfig, { imageSize: '2K' });
  assert.equal(loose.contents[0].parts.length, 1);
});

test('a reply\'s pictures are found, its thinking left out', () => {
  const reply = {
    candidates: [{
      content: {
        parts: [
          { text: 'a first idea', thought: true },
          { inlineData: { mimeType: 'image/png', data: 'c2tldGNo' }, thought: true },
          { text: 'Here it is.' },
          { inlineData: { mimeType: 'image/png', data: 'cGljdHVyZQ==' } }
        ]
      },
      finishReason: 'STOP'
    }]
  };
  assert.deepEqual(readReply(reply), { images: [{ mime: 'image/png', data: 'cGljdHVyZQ==' }], text: 'Here it is.', refused: null });
  // The other spelling of the same fields, and a reply wrapped in a list.
  assert.deepEqual(readReply([{ candidates: [{ content: { parts: [{ inline_data: { mime_type: 'image/jpeg', data: 'eA==' } }] } }] }]).images, [{ mime: 'image/jpeg', data: 'eA==' }]);
  // No picture: the reason, when one is given.
  assert.deepEqual(readReply({ candidates: [{ content: { parts: [{ text: 'I cannot draw that.' }] }, finishReason: 'IMAGE_SAFETY' }] }), { images: [], text: 'I cannot draw that.', refused: 'IMAGE_SAFETY' });
  assert.equal(readReply({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }).refused, 'PROHIBITED_CONTENT');
  assert.deepEqual(readReply({ candidates: [{ content: { parts: [{ text: 'Done.' }] }, finishReason: 'STOP' }] }), { images: [], text: 'Done.', refused: null });
  assert.deepEqual(readReply(null), { images: [], text: '', refused: null });
});

test('an error reply gives Google\'s own words', () => {
  const invalid = [{ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }] } }];
  assert.deepEqual(replyError(400, invalid), { message: 'API key not valid. Please pass a valid API key.', reason: 'API_KEY_INVALID' });
  assert.deepEqual(replyError(429, { error: { code: 429, message: 'Quota exceeded.', status: 'RESOURCE_EXHAUSTED' } }), { message: 'Quota exceeded.', reason: 'RESOURCE_EXHAUSTED' });
  assert.deepEqual(replyError(502, '<html>Bad gateway</html>'), { message: '<html>Bad gateway</html>', reason: '' });
  assert.deepEqual(replyError(500, null), { message: 'HTTP 500', reason: '' });
});

test('a mask keeps what of a picture lies under it', () => {
  const width = 4;
  const height = 1;
  const picture = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255, 70, 80, 90, 200, 0, 0, 0, 0]);
  const mask = new Uint8ClampedArray([0, 0, 0, 255, 9, 9, 9, 10, 0, 0, 0, 128, 0, 0, 0, 255]);
  const { layer, kept, astray } = maskLayer(picture, mask, width, height);
  // Solid under the mask; gone where the mask is only haze; thinned where it is half there; nothing where the
  // picture has nothing. The colours are the picture's, never the mask's.
  assert.deepEqual([...layer], [10, 20, 30, 255, 40, 50, 60, 0, 70, 80, 90, 100, 0, 0, 0, 0]);
  assert.equal(kept, 1);
  // Of the mask's three solid pixels, one lies where the picture is empty.
  assert.ok(Math.abs(astray - 1 / 3) < 1e-9);
  assert.deepEqual(picture[3], 255, 'the picture itself is untouched');
});
