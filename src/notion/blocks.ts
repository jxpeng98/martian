import {richText, supportedCodeLang, TableRowBlock} from './common.js';
// The explicit .js path works in NodeNext and avoids importing the SDK's
// Node HTTP transport types into parser-only projects.
import type {AppendBlockChildrenParameters} from '@notionhq/client/build/src/api-endpoints.js';

type SdkBlock = AppendBlockChildrenParameters['children'][number];
/** Notion's heading_4 wire shape, not yet present in SDK 5.26 typings. */
export interface HeadingFourBlock {
  object: 'block';
  type: 'heading_4';
  heading_4: {rich_text: RichText[]; children?: Block[]; is_toggleable?: boolean};
}
export type Block = SdkBlock | HeadingFourBlock;
export type BlockWithoutChildren = Exclude<
  (Block & {
    type: 'paragraph';
  })['paragraph']['children'],
  undefined
>[number];
export type RichText = (Block & {
  type: 'paragraph';
})['paragraph']['rich_text'][number];
export type EmojiRequest = ((Block & {
  object: 'block';
  type: 'callout';
})['callout']['icon'] & {type: 'emoji'})['emoji'];
export type ApiColor = Exclude<
  (Block & {
    object: 'block';
    type: 'callout';
  })['callout']['color'],
  undefined
>;

export function divider(): Block {
  return {
    object: 'block',
    type: 'divider',
    divider: {},
  };
}

export function paragraph(text: RichText[]): Block {
  return {
    object: 'block',
    type: 'paragraph',
    paragraph: {
      rich_text: text,
    },
  };
}

export function code(
  text: RichText[],
  lang: supportedCodeLang = 'plain text',
): Block {
  // remove annotations from code blocks if they exist
  text.forEach(item => {
    if (item.type === 'text' && item.annotations) {
      delete item.annotations;
    }
  });
  return {
    object: 'block',
    type: 'code',
    code: {
      rich_text: text,
      language: lang,
    },
  };
}

export function blockquote(
  text: RichText[] = [],
  children: Block[] = [],
): Block {
  return {
    object: 'block',
    type: 'quote',
    quote: {
      // By setting an empty rich text we prevent the "Empty quote" line from showing up at all
      rich_text: text.length ? text : [richText('')],
      // @ts-expect-error Typings are not perfect
      children,
    },
  };
}

export function image(url: string, caption?: RichText[]): Block {
  return {
    object: 'block',
    type: 'image',
    image: {
      ...(caption ? {caption} : {}),
      type: 'external',
      external: {
        url: url,
      },
    },
  };
}

export function pdf(url: string): Block {
  return {
    object: 'block',
    type: 'pdf',
    pdf: {
      type: 'external',
      external: {
        url,
      },
      caption: [],
    },
  } as Block;
}

export function file(url: string, name?: string): Block {
  return {
    object: 'block',
    type: 'file',
    file: {
      type: 'external',
      external: {
        url,
      },
      caption: [],
      name,
    },
  } as Block;
}

export function table_of_contents(): Block {
  return {
    object: 'block',
    type: 'table_of_contents',
    table_of_contents: {},
  };
}

export function headingOne(text: RichText[]): Block {
  return {
    object: 'block',
    type: 'heading_1',
    heading_1: {
      rich_text: text,
    },
  };
}

export function headingTwo(text: RichText[]): Block {
  return {
    object: 'block',
    type: 'heading_2',
    heading_2: {
      rich_text: text,
    },
  };
}

export function headingThree(text: RichText[]): Block {
  return {
    object: 'block',
    type: 'heading_3',
    heading_3: {
      rich_text: text,
    },
  };
}

export function headingFour(text: RichText[]): Block {
  return {object: 'block', type: 'heading_4', heading_4: {rich_text: text}};
}

export function toggle(
  richText: RichText[],
  children: Block[],
  color?: ApiColor,
): Block {
  return {
    object: 'block',
    type: 'toggle',
    toggle: {rich_text: richText, color: color ?? 'default', children},
  } as Block;
}

export function bulletedListItem(
  text: RichText[],
  children: Block[] = [],
): Block {
  return {
    object: 'block',
    type: 'bulleted_list_item',
    bulleted_list_item: {
      rich_text: text,
      // Notion accepts nested list children, but the SDK types only model
      // a single request's two-level append payload.
      // @ts-expect-error Typings are not recursive enough for deeper nesting
      children: children.length ? children : undefined,
    },
  };
}

export function numberedListItem(
  text: RichText[],
  children: Block[] = [],
): Block {
  return {
    object: 'block',
    type: 'numbered_list_item',
    numbered_list_item: {
      rich_text: text,
      // Notion accepts nested list children, but the SDK types only model
      // a single request's two-level append payload.
      // @ts-expect-error Typings are not recursive enough for deeper nesting
      children: children.length ? children : undefined,
    },
  };
}

export function toDo(
  checked: boolean,
  text: RichText[],
  children: Block[] = [],
): Block {
  return {
    object: 'block',
    type: 'to_do',
    to_do: {
      rich_text: text,
      checked: checked,
      // Notion accepts nested list children, but the SDK types only model
      // a single request's two-level append payload.
      // @ts-expect-error Typings are not recursive enough for deeper nesting
      children: children.length ? children : undefined,
    },
  };
}

export function table(children: TableRowBlock[], tableWidth: number): Block {
  return {
    object: 'block',
    type: 'table',
    table: {
      table_width: tableWidth,
      has_column_header: true,
      children: children?.length ? children : [],
    },
  };
}

export function tableRow(cells: RichText[][] = []): TableRowBlock {
  return {
    object: 'block',
    type: 'table_row',
    table_row: {
      cells: cells.length ? cells : [],
    },
  };
}

export function equation(value: string): Block {
  return {
    type: 'equation',
    equation: {
      expression: value,
    },
  };
}

export function callout(
  text: RichText[] = [],
  emoji: EmojiRequest = '👍',
  color: ApiColor = 'default',
  children: Block[] = [],
): Block {
  return {
    object: 'block',
    type: 'callout',
    callout: {
      rich_text: text.length ? text : [richText('')],
      icon: {
        type: 'emoji',
        emoji,
      },
      // @ts-expect-error See https://github.com/makenotion/notion-sdk-js/issues/575
      children,
      color,
    },
  };
}
