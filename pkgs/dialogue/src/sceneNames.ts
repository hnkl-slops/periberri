/**
 * The scenes of the `.pbtalk` scripts of a project, as keys. It is filled in by `.periberri/dialogueScenes.gen.d.ts`, which
 * every build and preview of the project writes.
 */
export interface DialogueScenes {}

/** The name of a scene of the project, or any string where the scenes are not known. */
export type DialogueSceneName = [keyof DialogueScenes] extends [never] ? string : keyof DialogueScenes;

/**
 * The type of a parameter that takes the name of a scene. A name written in the code has to be one of the project. One
 * that is only a `string`, such as from a save or a scene file, is taken as it is.
 */
export type SceneNameArgument<Name extends string> = string extends Name ? Name : DialogueSceneName;
