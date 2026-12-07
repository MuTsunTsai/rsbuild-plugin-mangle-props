<template>
	<div>{{ a.$common }}</div>
</template>

<script setup lang="ts">
	import { A } from "../a";

	const a = new A();
	a.$common = a.$exported ?? NS.$nsMember;
</script>
