import type { RequestHandler } from 'express'
import { AuthInputError, parseSimulatorAction } from '../auth/validation'
import { SimulatorControlError, simulator } from '../simulator/simulator.service'

export const simulate: RequestHandler = async (request, response) => {
  let action: 'start' | 'stop' | 'step'
  try { action = parseSimulatorAction(request.body) }
  catch (error) {
    response.status(400).json({ error: error instanceof AuthInputError ? error.message : 'Invalid request' })
    return
  }
  try {
    const simulatorStatus = await simulator.control(action)
    response.status(action === 'start' ? 202 : 200).json({ action, simulatorStatus })
  } catch (error) {
    if (error instanceof SimulatorControlError) {
      response.status(error.statusCode).json({ error: error.message })
      return
    }
    response.status(503).json({ error: 'Simulator control is unavailable' })
  }
}
