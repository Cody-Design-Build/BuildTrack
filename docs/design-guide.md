# BuildTrack design guide

Start with the person’s choices in **Settings → Appearance**. A button has a rectangular footprint. An icon button has equal width and height. Appearance determines how the corners look, from sharp squares to soft curves. Changing a theme or the Corners slider should update the whole interface immediately.

## Design a screen

1. Identify the primary action, the supporting actions and the information someone needs to decide. Use one prominent primary action per task. Keep secondary actions near the content they affect.
2. Match the existing page header, navigation, card edges and spacing. Anchor a panel’s close control to its upper-right edge, even when the window is much wider. Keep it visible on narrow screens.
3. Use the shared type scale, font and spacing. Let text wrap or truncate with a way to see its full value. Test long labels and larger text. Keep icon targets square when adjusting density.
4. Use semantic colours for background, foreground, border, muted content, primary actions and destructive actions. Use the theme’s paired foreground for contrast. Communicate state with text or an icon as well as colour.

## Appearance owns button shape

[Appearance](../src/appearance.ts) sets `--radius`. The [app stylesheet](../src/index.css) applies the kit’s `rounded-md` scale to action buttons, including native buttons, links styled as buttons and legacy `.btn` controls. At 0px the radius is zero. At 12px the button radius is 9px. The same rule applies to every variant, including icon-only, hover, pressed and disabled states.

Do not add a fixed radius, `rounded-full`, `rounded-none` or an inline corner override to a button. If an action needs different emphasis, choose a variant. A colour swatch, avatar or status dot inside a button may stay round. A switch keeps its track and thumb geometry because it represents an on/off state.

## Components and interactions

Before changing a screen, inspect the [shared UI kit](../src/components/ui/), the component you plan to use and a similar control elsewhere in the app. Use the existing component and its variants first. If a pattern needs to change across the app, update the shared component and review its callers.

- **Buttons.** Use [Button](../src/components/ui/button.tsx) and keep its corner radius, theme colours, hover and focus states. Use the default variant for primary actions, `outline` for visible secondary actions and `ghost` for quiet toolbar controls. Use an icon size variant for square controls.
- **Close controls.** Use the built-in dismiss control for dialogs and sheets. For a custom panel header, align the X with the panel’s right edge. Use a Lucide icon and an accessible name. Keep one dismiss button per panel. Use `asChild` when composing a sheet close action with a Button.
- **Layout.** Follow the surrounding page’s header, spacing and typography. Use semantic theme tokens such as `bg-card` and `text-muted-foreground`. Keep layout adjustments local and avoid overriding the component’s visual styling.
- **Interaction.** Preserve visible focus, hover, pressed and disabled states. Provide an accessible name for every icon action. Keep the focus indicator visible and support keyboard activation.

For example, the Settings header uses this visible secondary action.

```tsx
<Button variant="outline" size="icon-lg" aria-label="Close Settings" onClick={closeSettings}>
  <X className="size-5" />
</Button>
```

## Verify before handoff

Run the [local sample app](development.md#run-it-locally). Open Settings → Appearance and change Corners from Square to Rounded and back. Check the X, accent choices and the control you changed. Verify both the outer shape and the action. Check desktop and phone widths, light and dark colours, keyboard focus and larger text. Restore your original preferences afterward.

For the automated corner check, run `node scripts/native-agent.mjs` and then `node scripts/settings-view-test.mjs` in a second terminal. The test uses a disposable browser profile and checks both ends of the slider.
