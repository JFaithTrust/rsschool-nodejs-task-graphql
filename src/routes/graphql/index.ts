import { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { createGqlResponseSchema, gqlResponseSchema } from './schemas.js';
import { execute, GraphQLSchema, parse, specifiedRules, validate } from 'graphql';
import { PrismaClient } from '@prisma/client';
import type { DocumentNode } from 'graphql';

type GraphQLContext = {
  prisma: PrismaClient;
};

const schema = new GraphQLSchema({});

const plugin: FastifyPluginAsyncTypebox = async (fastify) => {
  fastify.route({
    url: '/',
    method: 'POST',
    schema: {
      ...createGqlResponseSchema,
      response: {
        200: gqlResponseSchema,
      },
    },
    async handler(req) {
      const contextValue: GraphQLContext = {
        prisma: fastify.prisma,
      };

      let document: DocumentNode;

      try {
        document = parse(req.body.query);
      } catch (error) {
        return {
          errors: [error as Error],
        };
      }

      const validationErrors = validate(schema, document, [...specifiedRules]);
      if (validationErrors.length > 0) {
        return { errors: validationErrors };
      }

      return execute({
        schema,
        document,
        contextValue,
        variableValues: req.body.variables,
      })
    },
  });
};

export default plugin;
