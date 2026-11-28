---
name: AudioPlayer unmount on controls hide
description: Why audio stopped when the controls bar hid — and how it was fixed.
---

# AudioPlayer Unmount Bug

## Root cause
`AudioPlayer` was rendered inside `{showControls && <motion.div>...</motion.div>}`. The 4-second inactivity timer (`setShowControls(false)`) unmounted the component entirely, killing all audio state — no error, no "ended" event, just silence.

## Fix
Replaced the conditional render with a permanent mount + CSS animation:

```jsx
<motion.div
  animate={{ opacity: showControls ? 1 : 0, y: showControls ? 0 : 20 }}
  style={{ pointerEvents: showControls ? "auto" : "none" }}
>
  <AudioPlayer ... />
</motion.div>
```

AudioPlayer is always mounted. The bar slides visually but audio is never interrupted.

**Why:** Any component that owns audio/media state (HTMLAudioElement, Web Audio, refs) must never be conditionally rendered with `{condition && <Component>}` when the condition can toggle during active playback. Use CSS visibility/opacity instead.

## How to identify
Log signature: `HTMLAudioElement destroyed — cleaning up` appearing mid-playback with no preceding `ended` or `error` event. Interval was ~equal to the inactivity timer value.
