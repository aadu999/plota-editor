/**
 * The diagram-type corpus the import readers are measured against.
 *
 * One snippet per Mermaid diagram type, in the shapes Mermaid's own docs use,
 * plus the indented-Markdown mind maps a markmap editor produces. Shared by
 * `tests/mermaidTypes.test.mjs` and the coverage table in the changelog so the
 * "before"/"after" numbers are taken from the same bytes.
 */

export const MINDMAP = `mindmap
  root((mindmap))
    Origins
      Long history
      ::icon(fa fa-book)
      Popularisation
        British popular psychology author Tony Buzan
    Research
      On effectiveness<br/>and features
      On Automatic creation
        Uses
            Creative techniques
            Strategic planning
            Argument mapping
    Tools
      Pen and paper
      Mermaid`;

export const MINDMAP_SHAPES = `mindmap
  id1)Root shape(
    id2[Square]
    id3(Rounded square)
    id4((Circle))
    id5))Bang((
    id6)Cloud(
    id7{{Hexagon}}
    I am the default shape
    :::urgent large`;

export const CLASS_DIAGRAM = `classDiagram
    Animal <|-- Duck
    Animal <|-- Fish
    Animal <|-- Zebra
    Animal : +int age
    Animal : +String gender
    Animal: +isMammal()
    Animal: +mate()
    class Duck{
        +String beakColor
        +swim()
        +quack()
    }
    class Fish{
        -int sizeInFeet
        -canEat()
    }
    class Zebra{
        +bool is_wild
        +run()
    }
    Duck "1" --> "*" Fish : eats`;

export const STATE_DIAGRAM = `stateDiagram-v2
    [*] --> Still
    Still --> [*]
    Still --> Moving
    Moving --> Still
    Moving --> Crash
    Crash --> [*]
    state Moving {
        [*] --> Rolling
        Rolling --> Sliding : slippery
        Sliding --> [*]
    }`;

export const ER_DIAGRAM = `erDiagram
    CUSTOMER ||--o{ ORDER : places
    CUSTOMER ||--|{ DELIVERY-ADDRESS : has
    ORDER ||--|{ ORDER-ITEM : contains
    PRODUCT ||--o{ ORDER-ITEM : "ordered in"
    CUSTOMER {
        string name
        string custNumber PK
        string sector
    }
    ORDER {
        int orderNumber PK
        string deliveryAddress
    }
    ORDER-ITEM {
        int quantity
        float price
    }`;

export const GANTT = `gantt
    title A Gantt Diagram
    dateFormat YYYY-MM-DD
    section Section
        A task          :a1, 2014-01-01, 30d
        Another task    :after a1, 20d
    section Another
        Task in Another :2014-01-12, 12d
        another task    :24d`;

export const JOURNEY = `journey
    title My working day
    section Go to work
      Make tea: 5: Me
      Go upstairs: 3: Me
      Do work: 1: Me, Cat
    section Go home
      Go downstairs: 5: Me
      Sit down: 5: Me`;

export const PIE = `pie title Pets adopted by volunteers
    "Dogs" : 386
    "Cats" : 85
    "Rats" : 15`;

export const TIMELINE = `timeline
    title History of Social Media Platform
    2002 : LinkedIn
    2004 : Facebook : Google
    2005 : YouTube
    2006 : Twitter`;

export const QUADRANT = `quadrantChart
    title Reach and engagement of campaigns
    x-axis Low Reach --> High Reach
    y-axis Low Engagement --> High Engagement
    quadrant-1 We should expand
    quadrant-2 Need to promote
    quadrant-3 Re-evaluate
    quadrant-4 May be improved
    Campaign A: [0.3, 0.6]
    Campaign B: [0.45, 0.23]`;

export const GITGRAPH = `gitGraph
   commit
   commit
   branch develop
   checkout develop
   commit
   checkout main
   merge develop
   commit`;

export const C4CONTEXT = `C4Context
      title System Context diagram for Internet Banking System
      Person(customerA, "Banking Customer A", "A customer of the bank.")
      System(SystemAA, "Internet Banking System", "Allows customers to view information.")
      Rel(customerA, SystemAA, "Uses")`;

export const REQUIREMENT = `requirementDiagram
    requirement test_req {
    id: 1
    text: the test text.
    risk: high
    verifymethod: test
    }
    element test_entity {
    type: simulation
    }
    test_entity - satisfies -> test_req`;

export const BLOCK_BETA = `block-beta
  columns 3
  a b c
  d
  block:group1
    e f
  end`;

// ───────────────────────────────────────────── markmap / indented Markdown

/** The markmap editor's own default document, trimmed of its front matter. */
export const MARKMAP_DEFAULT = `# markmap

## Links

- [Website](https://markmap.js.org/)
- [GitHub](https://github.com/gera2ld/markmap)

## Related Projects

- [coc-markmap](https://github.com/gera2ld/coc-markmap) for Neovim
- [markmap-vscode](https://marketplace.visualstudio.com/items?itemName=gera2ld.markmap-vscode) for VSCode

## Features

Note that if blocks and lists appear at the same level, the lists will be ignored.

### Lists

- **strong** ~~del~~ *italic* ==highlight==
- \`inline code\`
- Multiple lines`;

/** Headings only — no bullets at all. */
export const MARKMAP_HEADINGS = `# Product Strategy

## Discovery

### Interviews

### Surveys

## Delivery

### Roadmap

### Staffing`;

/** Bullets only, no headings — an outline pasted from a notes app. */
export const MARKMAP_BULLETS = `- Release 4.0
  - Platform
    - Auth rewrite
    - Rate limiting
  - Mobile
    - Offline cache
- Release 4.1
  - Billing`;

// ───────────────────────────────────────────── negatives (must NOT be a mind map)

export const PROSE = `The quarterly review went well overall. Revenue was up eleven percent
against a plan that assumed six, and churn held flat even after the price change
in March. The one soft spot was onboarding: median time to first value slipped
from four days to nine, and support volume rose with it.

We agreed to hold the price and put two engineers on onboarding for the quarter.`;

export const MARKDOWN_TABLE = `# Results

| Quarter | Revenue | Churn |
| ------- | ------- | ----- |
| Q1      | 1.2M    | 2.1%  |
| Q2      | 1.4M    | 2.0%  |`;

export const MARKDOWN_PROSE_DOC = `# Release notes

We shipped the new importer this week. It reads the formats people actually
paste, and it says which one it saw when it cannot read them.

Thanks to everyone who filed a report.`;

/**
 * The hard negative: a real article. It has enough headings to clear the
 * "3 outline lines on 2 levels" floor, so only the proportion rule can reject
 * it — 4 outline lines of 13.
 */
export const MARKDOWN_ARTICLE = `# Why the importer got slower

We shipped the new reader in March and within a week three people reported that
pasting a large draw.io file took noticeably longer than it used to.

## What we measured

The inflate step was never the problem. Profiling a 2.4 MB export showed 80 % of
the time inside the layout pass, which now runs once per container instead of
once per document.

## What we changed

Container interiors are laid out once and reused by every candidate placement,
so the cost is one extra run over the frames rather than over every shape.

## What is left

The scoring pass is still quadratic in the number of connectors.`;

export const CORPUS = [
  ['mindmap', MINDMAP],
  ['mindmap (shapes)', MINDMAP_SHAPES],
  ['classDiagram', CLASS_DIAGRAM],
  ['stateDiagram-v2', STATE_DIAGRAM],
  ['erDiagram', ER_DIAGRAM],
  ['gantt', GANTT],
  ['journey', JOURNEY],
  ['pie', PIE],
  ['timeline', TIMELINE],
  ['quadrantChart', QUADRANT],
  ['gitGraph', GITGRAPH],
  ['C4Context', C4CONTEXT],
  ['requirementDiagram', REQUIREMENT],
  ['block-beta', BLOCK_BETA],
  ['markmap (default doc)', MARKMAP_DEFAULT],
  ['markmap (headings only)', MARKMAP_HEADINGS],
  ['markmap (bullets only)', MARKMAP_BULLETS],
  ['plain prose', PROSE],
  ['markdown table', MARKDOWN_TABLE],
  ['markdown prose doc', MARKDOWN_PROSE_DOC],
  ['markdown article', MARKDOWN_ARTICLE],
];
