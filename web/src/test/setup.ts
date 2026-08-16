import "@testing-library/jest-dom/vitest";
// testing-library auto-cleanup needs vitest globals (not enabled here):
// register it explicitly so each test starts from a clean DOM.
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(cleanup);
