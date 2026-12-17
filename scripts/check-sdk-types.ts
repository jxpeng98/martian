import {Client} from '@notionhq/client';
import type {BlockChildrenAppendClient} from '../src/notion/upload.js';

// Compile-time public API check; not executed or shipped in the package.
export const acceptsOfficialClient: Client extends BlockChildrenAppendClient
  ? true
  : never = true;
