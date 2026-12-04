<script lang="ts">
  import XIcon from '@lucide/svelte/icons/x';
  let { iconSize }: { iconSize: number } = $props();
</script>

<button class="size-9 rounded-full" aria-label="Close"
  ><XIcon size={iconSize} /></button
>
