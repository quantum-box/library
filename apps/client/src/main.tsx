import { RouterProvider } from '@tanstack/react-router'
import { listenForHostedSignIn } from './lib/hostedSignIn'
import { mountClient } from './mountClient'
import { router } from './router'

// Before mounting: the web callback reads the URL the router would replace.
void listenForHostedSignIn()
mountClient(<RouterProvider router={router} />)
