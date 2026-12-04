<script lang="ts">
  let { count }: { count: number } = $props();
</script>

<span
  class="flex size-5 items-center justify-center rounded-full bg-primary text-xs text-primary-foreground"
  >{count}</span
>
