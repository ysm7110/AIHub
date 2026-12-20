// [cc] The only ECharts parts the app uses (bar / line / pie, grid, tooltip, legend, title, canvas). This file is
// only reached through `import('./echartsSetup')` in Charts.tsx, so ECharts is a separate chunk that is downloaded
// the first time an answer really holds an ```aihub-chart block. Nothing here loads from the network.
import { init, use } from 'echarts/core'
import { BarChart, LineChart, PieChart } from 'echarts/charts'
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

use([BarChart, LineChart, PieChart, GridComponent, TooltipComponent, LegendComponent, TitleComponent, CanvasRenderer])

export { init }
