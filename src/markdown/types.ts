// From https://github.com/syntax-tree/mdast

import type {Node} from 'unist';
import type {ApiColor, EmojiRequest} from '../notion/blocks.js';

export interface SyntaxOptions {
  /** Opt in per document. Leave disabled to reproduce 1.3.x rendering. */
  extendedSyntax?: boolean;
  /** Interpret a leading emoji in a blockquote as a callout icon. */
  enableEmojiCallouts?: boolean;
  /** Callout names are matched case-insensitively. */
  callouts?: Record<
    string,
    {title?: string; color?: ApiColor; emoji?: EmojiRequest}
  >;
}

export interface Container extends Parent {
  type: 'container';
  kind: 'toggle' | 'callout';
  title: PhrasingContent[];
  emoji?: EmojiRequest;
  color?: ApiColor;
  heading?: 1 | 2 | 3 | 4;
  children: FlowContent[];
}

export interface Styled extends Parent {
  type: 'styled';
  style: {
    underline?: boolean;
    color?: ApiColor;
    bold?: boolean;
    italic?: boolean;
    strikethrough?: boolean;
  };
  children: PhrasingContent[];
}

export interface Parent extends Node {
  children: MdastContent[];
}

export interface Literal extends Node {
  value: string;
}

export interface Root extends Parent {
  type: 'root';
  children: FlowContent[];
}

export interface Paragraph extends Parent {
  type: 'paragraph';
  children: PhrasingContent[];
}

export interface Heading extends Parent {
  type: 'heading';
  depth: 1 | 2 | 3 | 4 | 5 | 6;
  children: PhrasingContent[];
}

export interface ThematicBreak extends Node {
  type: 'thematicBreak';
}

export interface Blockquote extends Parent {
  type: 'blockquote';
  children: FlowContent[];
}

export interface List extends Parent {
  type: 'list';
  ordered?: boolean;
  start?: number;
  spread?: boolean;
  children: ListContent[];
}

export interface ListItem extends Parent {
  type: 'listitem';
  checked?: boolean | undefined | null;
  spread?: boolean;
  children: FlowContent[];
}

export interface HTML extends Literal {
  type: 'html';
}

export interface Code extends Literal {
  type: 'code';
  lang?: string;
  meta?: string;
}

export interface Math extends Literal {
  type: 'math';
}

export interface Definition extends Node {
  type: 'definition';
}

export interface Text extends Literal {
  type: 'text';
  literal?: boolean;
}

export interface Emphasis extends Parent {
  type: 'emphasis';
  children: PhrasingContent[];
}

export interface Strong extends Parent {
  type: 'strong';
  children: PhrasingContent[];
}

export interface Delete extends Parent {
  type: 'delete';
  children: PhrasingContent[];
}

export interface InlineCode extends Literal {
  type: 'inlineCode';
  fromTag?: boolean;
}

export interface InlineMath extends Literal {
  type: 'inlineMath';
}

export interface Break extends Node {
  type: 'break';
  hard?: boolean;
}

export interface Link extends Parent, Resource {
  type: 'link';
  children: StaticPhrasingContent[];
}

export interface Image extends Resource {
  type: 'image';
  alt?: string | null;
}

export interface LinkReference extends Parent {
  type: 'linkReference';
  children: StaticPhrasingContent[];
}

export interface ImageReference extends Node {
  type: 'imageReference';
}

export interface Resource extends Node {
  url: string;
  title?: string;
}

export interface Table extends Parent {
  type: 'table';
  align?: ('left' | 'right' | 'center')[];
  children: TableContent[];
}

export interface TableRow extends Parent {
  type: 'tableRow';
  children: RowContent[];
}

export interface TableCell extends Parent {
  type: 'tableCell';
  children: PhrasingContent[];
}

export type MdastContent =
  | FlowContent
  | ListContent
  | PhrasingContent
  | TableContent
  | RowContent;

export type FlowContent =
  | Container
  | Blockquote
  | Code
  | Heading
  | HTML
  | List
  | Image
  | ImageReference
  | ThematicBreak
  | Content
  | Table
  | Math;

export type Content = Definition | Paragraph;

export type ListContent = ListItem;

export type PhrasingContent = Link | LinkReference | StaticPhrasingContent;

export type StaticPhrasingContent =
  | Styled
  | Image
  | Break
  | Emphasis
  | HTML
  | ImageReference
  | InlineCode
  | Strong
  | Text
  | Delete
  | InlineMath;

export type TableContent = TableRow;

export type RowContent = TableCell;
