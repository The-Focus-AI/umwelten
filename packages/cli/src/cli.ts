import { Command } from "commander";
import { sessionsCommand } from "@umwelten/sessions";
import { supplierCommand } from "@umwelten/supplier";
import { mycelCommand } from "@umwelten/mycel/command.js";

export const program = new Command("umwelten")
  .version("0.7.1")
  .description(
    "Model evaluations, cross-harness session sensemaking, DurableHabitats, and the Mycel Token Exchange — built on Pi and Pi Durable",
  );

program.addCommand(sessionsCommand);
program.addCommand(supplierCommand);
program.addCommand(mycelCommand);
