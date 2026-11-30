/// <reference types="vite/client" />
import type { CakappApi } from '../../shared/types'

declare global {
  interface Window {
    cakapp: CakappApi
    yogurt: CakappApi
    Cakapp: CakappApi
  }
}
