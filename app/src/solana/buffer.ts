// @solana/web3.js and the SDK's Borsh code use Node's global Buffer; the browser gets the `buffer` package instead.
// Imported first by every module here that reaches the SDK, so it runs before any of that code does.
import { Buffer } from "buffer";

globalThis.Buffer ??= Buffer;
