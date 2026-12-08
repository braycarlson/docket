import '@fontsource-variable/inter/wght.css'
import './styles/app.css'

import { render } from '@solidjs/web'

import { assert } from './lib/assert'
import { App } from './view/app'


const root = globalThis.document.querySelector('#root')

assert(root !== null, 'the page has no #root element')

render(() => <App />, root)
