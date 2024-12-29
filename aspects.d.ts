import { Duration } from './duration';
import { User } from './user';

type Aspect<AspectType extends Function> = AspectType;

/**
 * Function to wrap a function with aspects, such as authentication, logging, error handling, etc.
 * @param aspects 
 * @param fn 
 */
export function withAspects<FunctionType extends Function>(aspects: Aspect[], fn: FunctionType): FunctionType; // TODO: check why async await needs to be supported
