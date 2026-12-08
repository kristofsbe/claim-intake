import { NodeRuntime } from "@effect/platform-node"
import { Layer } from "effect"
import { AppLive } from "./App.ts"

Layer.launch(AppLive).pipe(NodeRuntime.runMain)
