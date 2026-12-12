// Built-in original IELTS Academic sample passage so you can test every feature immediately
// (double-click word context, sentence breakdown, strict fullscreen exam, review & drills).
export function createSampleTest() {
  return {
    id: 'sample_vertical_forests',
    title: 'Sample Academic Practice — Vertical Forests & Urban Cooling',
    sourceFile: 'Built-in Sample',
    kind: 'academic',
    difficulty: 'Medium',
    tags: ['architecture', 'environment', 'urban'],
    rating: 5,
    createdAt: Date.now(),
    totalQuestions: 10,
    missingAnswers: [],
    parts: [
      {
        part: 1,
        title: 'Vertical Forests: Reclaiming the Urban Canopy',
        paragraphs: [
          {
            label: 'A',
            heading: false,
            text: 'As metropolitan populations expand, concrete and asphalt displace vegetation, intensifying the urban heat island effect. Conventional parks remain vital, yet soaring land prices in dense financial districts make horizontal green space increasingly scarce. In response, architects have begun integrating mature trees directly into high-rise facades, transforming glass-and-steel towers into vertical ecosystems.',
          },
          {
            label: 'B',
            heading: false,
            text: 'Milan’s Bosco Verticale, completed in 2014, became the most widely cited prototype. Its cantilevered concrete balconies support nearly 800 trees alongside thousands of shrubs and perennials. Engineers had to recalculate wind loads extensively because foliage at twenty storeys experiences gusts far stronger than those at street level. Steel cables tether the tallest trunks to prevent uprooting during severe storms.',
          },
          {
            label: 'C',
            heading: false,
            text: 'Thermal monitoring conducted over three summers revealed measurable microclimatic gains. Shaded exterior walls stayed up to 3 degrees Celsius cooler than adjacent glass towers, reducing indoor air-conditioning demand by roughly a quarter. Furthermore, the dense leaf cover trapped fine particulate matter and dampened traffic noise, offering residents an unexpected acoustic buffer.',
          },
          {
            label: 'D',
            heading: false,
            text: 'Nevertheless, sceptics question whether vertical forests represent an equitable climate solution. Reinforced slabs, specialised irrigation networks, and arborists who abseil down facades to prune branches add between 5 and 10 percent to construction and maintenance budgets. Critics argue that unless municipal subsidies lower these costs, vegetated towers risk remaining luxury landmarks rather than scalable public housing.',
          },
          {
            label: 'E',
            heading: false,
            text: 'Recent projects in Eindhoven and Singapore attempt to address that critique by standardising prefabricated planter modules and selecting hardy native species that require minimal pruning. Early lifecycle assessments indicate that when low-carbon timber frames replace heavy reinforced concrete, the embodied carbon penalty drops sharply, turning vertical greenery from an architectural curiosity into a pragmatic urban tool.',
          },
        ],
        groups: [
          {
            id: 'sg_1',
            heading: 'Questions 1–4',
            instructions: 'Do the following statements agree with the information given in the passage?\nWrite TRUE, FALSE, or NOT GIVEN.',
            wordLimit: '',
            type: 'tfng',
            optionBox: null,
            questions: [
              { num: 1, type: 'tfng', text: 'High land costs in city centres make it difficult to build traditional horizontal parks.', options: ['TRUE', 'FALSE', 'NOT GIVEN'], answers: ['TRUE'] },
              { num: 2, type: 'tfng', text: 'Trees placed on upper storeys face weaker wind speeds than those planted on the ground.', options: ['TRUE', 'FALSE', 'NOT GIVEN'], answers: ['FALSE'] },
              { num: 3, type: 'tfng', text: 'Residents of Bosco Verticale paid no utility bills during the three-year thermal study.', options: ['TRUE', 'FALSE', 'NOT GIVEN'], answers: ['NOT GIVEN'] },
              { num: 4, type: 'tfng', text: 'Using prefabricated planters and native plants can help reduce the upkeep of vertical forests.', options: ['TRUE', 'FALSE', 'NOT GIVEN'], answers: ['TRUE'] },
            ],
          },
          {
            id: 'sg_2',
            heading: 'Questions 5–7',
            instructions: 'Which paragraph contains the following information? Choose the correct letter, A–E.',
            wordLimit: '',
            type: 'matching',
            optionBox: null,
            questions: [
              { num: 5, type: 'matching', text: 'A reference to specialist gardeners who maintain high-altitude plants using ropes', options: ['A', 'B', 'C', 'D', 'E'], answers: ['D'] },
              { num: 6, type: 'matching', text: 'Evidence that tree-covered towers lower electricity use for cooling', options: ['A', 'B', 'C', 'D', 'E'], answers: ['C'] },
              { num: 7, type: 'matching', text: 'Structural precautions taken to stop tall trees from blowing over', options: ['A', 'B', 'C', 'D', 'E'], answers: ['B'] },
            ],
          },
          {
            id: 'sg_3',
            heading: 'Questions 8–10',
            instructions: 'Complete the summary below. Write ONE WORD ONLY from the passage for each answer.',
            wordLimit: 'ONE WORD ONLY',
            type: 'completion',
            optionBox: null,
            blocks: [
              { heading: true, text: 'Balancing Benefits and Costs' },
              { heading: false, text: 'Summer measurements showed that leaf cover acts as an {{q8}} barrier against street traffic while cooling exterior walls. However, reinforced balconies and specialist care raise project {{q9}} noticeably. Newer developments pair native vegetation with low-carbon {{q10}} structures to make vertical greenery more sustainable.' },
            ],
            questions: [
              { num: 8, type: 'completion', text: 'leaf cover acts as an _____ (8) barrier against street traffic', answers: ['acoustic'] },
              { num: 9, type: 'completion', text: 'specialist care raise project _____ (9) noticeably', answers: ['budgets'] },
              { num: 10, type: 'completion', text: 'pair native vegetation with low-carbon _____ (10) structures', answers: ['timber'] },
            ],
          },
        ],
      },
    ],
  };
}
