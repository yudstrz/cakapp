#!/usr/bin/env node
import { createMcpStdioBridge } from '../src/bridge.mjs'

const bridge = createMcpStdioBridge()
bridge.start()
