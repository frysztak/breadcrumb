import { prepareSharpRuntime } from "./sharp-runtime.js";

await prepareSharpRuntime();

// Sharp must be imported only after compiled assets have been extracted and
// the patched Sharp loader has been given the physical addon path.
const sharp = (await import("sharp")).default;

export default sharp;
