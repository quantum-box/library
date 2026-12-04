import { RouterProvider } from '@tanstack/react-router'
import { mountClient } from './mountClient'
import { router } from './router'

mountClient(<RouterProvider router={router} />)
