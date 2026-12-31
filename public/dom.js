// @ts-nocheck -- existing strict-lint exception, tracked in #266
// DOM lookup shared by the screen controllers. Call after DOMContentLoaded.
export const $ = id => document.getElementById(id);

// A capture flash that is off screen never ends, so it would play when next shown.
export const dropCaptureFlashes = () =>
  document.querySelectorAll('.avatar.captured-in').forEach(avatar => avatar.classList.remove('captured-in'));
