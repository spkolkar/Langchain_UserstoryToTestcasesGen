import express from 'express'
import { ModelRoutingError } from '../llm/modelErrors'
import { ModelRouter } from '../llm/modelRouter'
import { SYSTEM_PROMPT, buildPrompt } from '../prompt'
import { GenerateRequestSchema } from '../schemas'

export interface GenerateRouterOptions {
  exposeSafeDiagnostics?: boolean
}

export function createGenerateRouter(
  modelRouter: Pick<ModelRouter, 'invoke'> = new ModelRouter(),
  options: GenerateRouterOptions = {
    exposeSafeDiagnostics: process.env.NODE_ENV !== 'production'
  }
): express.Router {
  const router = express.Router()

  router.post('/', async (req: express.Request, res: express.Response): Promise<void> => {
    try {
      const validationResult = GenerateRequestSchema.safeParse(req.body)
      if (!validationResult.success) {
        res.status(400).json({
          error: `Validation error: ${validationResult.error.message}`
        })
        return
      }

      const userPrompt = buildPrompt(validationResult.data)
      try {
        const modelResponse = await modelRouter.invoke(
          'test-case-generation',
          SYSTEM_PROMPT,
          userPrompt
        )
        res.json({
          cases: modelResponse.cases,
          model: modelResponse.model,
          promptTokens: modelResponse.promptTokens,
          completionTokens: modelResponse.completionTokens
        })
      } catch (error) {
        if (!(error instanceof ModelRoutingError)) {
          console.error('LLM request failed (category=internal)')
        }
        const diagnostic = options.exposeSafeDiagnostics
          ? error instanceof ModelRoutingError
            ? ` (category=${error.category}, status=${error.statusCode ?? 'none'}, providerCode=${error.providerCode ?? 'none'}, model=${sanitizeDiagnosticModel(error.model)}, attempts=${error.attempts})`
            : ' (category=internal)'
          : ''
        res.status(502).json({
          error: `Failed to generate tests from LLM service${diagnostic}`
        })
      }
    } catch {
      console.error('Error in generate route (category=internal)')
      res.status(500).json({
        error: 'Internal server error'
      })
    }
  })

  return router
}

function sanitizeDiagnosticModel(model: string): string {
  return model.replace(/[\u0000-\u001f\u007f]/g, '_').slice(0, 100)
}

const modelRouter = new ModelRouter()
export const generateRouter = createGenerateRouter(modelRouter)

export function initializeModelRouting(): void {
  modelRouter.initialize()
}
