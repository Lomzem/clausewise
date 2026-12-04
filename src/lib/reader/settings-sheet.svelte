<script lang="ts">
  import AArrowDownIcon from '@lucide/svelte/icons/a-arrow-down';
  import AArrowUpIcon from '@lucide/svelte/icons/a-arrow-up';
  import ALargeSmallIcon from '@lucide/svelte/icons/a-large-small';
  import { Button } from '#lib/components/ui/button/index.js';
  import * as Sheet from '#lib/components/ui/sheet/index.js';
  import * as ToggleGroup from '#lib/components/ui/toggle-group/index.js';
  import {
    columnWidths,
    fonts,
    lineSpacings,
    member,
    stepSize,
    textSizes,
    type Settings
  } from './settings';

  let {
    settings,
    onchange
  }: { settings: Settings; onchange: (next: Settings) => void } = $props();

  const id = $props.id();
  const set = (patch: Partial<Settings>) => onchange({ ...settings, ...patch });
  const colorChoices = ['on', 'off'] as const;
</script>

<Sheet.Root>
  <Sheet.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="icon-lg"
        aria-label="Text settings"
      >
        <ALargeSmallIcon />
      </Button>
    {/snippet}
  </Sheet.Trigger>
  <Sheet.Content side="bottom">
    <div class="flex max-h-dvh flex-col gap-4">
      <Sheet.Header>
        <Sheet.Title>Text settings</Sheet.Title>
      </Sheet.Header>
      <div class="grid min-h-0 gap-3 overflow-y-auto px-4 pb-6">
        <div class="flex items-center justify-between gap-4">
          <span id="{id}-size">Text size</span>
          <div role="group" aria-labelledby="{id}-size" class="flex gap-2">
            <Button
              variant="outline"
              size="icon-lg"
              aria-label="Smaller text"
              disabled={settings.size === textSizes[0]}
              onclick={() => set({ size: stepSize(settings.size, -1) })}
            >
              <AArrowDownIcon />
            </Button>
            <Button
              variant="outline"
              size="icon-lg"
              aria-label="Larger text"
              disabled={settings.size === textSizes.at(-1)}
              onclick={() => set({ size: stepSize(settings.size, 1) })}
            >
              <AArrowUpIcon />
            </Button>
          </div>
        </div>
        <div class="flex items-center justify-between gap-4">
          <span id="{id}-spacing">Line spacing</span>
          <ToggleGroup.Root
            type="single"
            variant="outline"
            size="lg"
            aria-labelledby="{id}-spacing"
            bind:value={
              () => settings.spacing,
              (value) => {
                const spacing = member(lineSpacings, value);
                if (spacing) set({ spacing });
              }
            }
          >
            <ToggleGroup.Item value="tight">Tight</ToggleGroup.Item>
            <ToggleGroup.Item value="normal">Normal</ToggleGroup.Item>
            <ToggleGroup.Item value="loose">Loose</ToggleGroup.Item>
          </ToggleGroup.Root>
        </div>
        <div class="flex items-center justify-between gap-4">
          <span id="{id}-width">Column width</span>
          <ToggleGroup.Root
            type="single"
            variant="outline"
            size="lg"
            aria-labelledby="{id}-width"
            bind:value={
              () => settings.width,
              (value) => {
                const width = member(columnWidths, value);
                if (width) set({ width });
              }
            }
          >
            <ToggleGroup.Item value="narrow">Narrow</ToggleGroup.Item>
            <ToggleGroup.Item value="medium">Medium</ToggleGroup.Item>
            <ToggleGroup.Item value="wide">Wide</ToggleGroup.Item>
          </ToggleGroup.Root>
        </div>
        <div class="flex items-center justify-between gap-4">
          <span id="{id}-font">Font</span>
          <ToggleGroup.Root
            type="single"
            variant="outline"
            size="lg"
            aria-labelledby="{id}-font"
            bind:value={
              () => settings.font,
              (value) => {
                const font = member(fonts, value);
                if (font) set({ font });
              }
            }
          >
            <ToggleGroup.Item value="sans">Sans</ToggleGroup.Item>
            <ToggleGroup.Item value="serif">Serif</ToggleGroup.Item>
          </ToggleGroup.Root>
        </div>
        <div class="flex items-center justify-between gap-4">
          <span id="{id}-colors">Word colors</span>
          <ToggleGroup.Root
            type="single"
            variant="outline"
            size="lg"
            aria-labelledby="{id}-colors"
            bind:value={
              () => (settings.colors ? 'on' : 'off'),
              (value) => {
                const colors = member(colorChoices, value);
                if (colors) set({ colors: colors === 'on' });
              }
            }
          >
            <ToggleGroup.Item value="on">On</ToggleGroup.Item>
            <ToggleGroup.Item value="off">Off</ToggleGroup.Item>
          </ToggleGroup.Root>
        </div>
      </div>
    </div>
  </Sheet.Content>
</Sheet.Root>
