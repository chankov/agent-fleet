import test from "node:test";
import {exercise} from "./durable-entry.fixture.ts";
test('crash before host action: UI remains passive and racing starts execute once', {timeout:60000}, t=>exercise(t,false,'before'));
test('changed worktree fences activation of the original pending command', {timeout:60000}, t=>exercise(t,false,'worktree'));
test('crash after published result: UI and racing starts reuse the receipt', {timeout:60000}, t=>exercise(t,false,'result'));
test("host crash after external commit before receipt: observation is passive and restart cannot replay", {timeout:60000}, t=>exercise(t,false,true));

test('reattached UI sees original pending decision and cancellation fences late approval', {timeout:60000}, t=>exercise(t,false,'decision'));
test('read time budget expires before delayed approval; no protected content delivered', {timeout:90000}, t=>exercise(t,false,'expiry'));
test('Herdr panel observes original decision passively after UI death', {timeout:90000}, t=>exercise(t,false,'panel'));
test('Herdr reads authoritative cancellation while the original UI projection remains', {timeout:90000}, t=>exercise(t,false,'panel-cancel'));
