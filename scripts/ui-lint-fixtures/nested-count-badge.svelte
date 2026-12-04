<script lang="ts">
  let { count }: { count: number } = $props();
</script>

<span
  class="flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground"
  ><span>{count}</span></span
>
