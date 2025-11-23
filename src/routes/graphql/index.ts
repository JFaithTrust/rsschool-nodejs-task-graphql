import { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { createGqlResponseSchema, gqlResponseSchema } from './schemas.js';
import { execute, GraphQLSchema, parse, specifiedRules, validate } from 'graphql';
import {
  MemberType as PrismaMemberType,
  Post as PrismaPost,
  PrismaClient,
  Profile as PrismaProfile,
  User as PrismaUser,
} from '@prisma/client';
import type { DocumentNode } from 'graphql';
import DataLoader from 'dataloader';
import { MemberTypeId } from '../../routes/member-types/schemas.js';

type GraphQLContext = {
  prisma: PrismaClient;
  loaders: ReturnType<typeof createLoaders>;
};

const schema = new GraphQLSchema({});

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

function groupBy<T, K>(items: T[], keyFn: (item: T) => K) {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const key = keyFn(item);
    const group = map.get(key) ?? [];
    group.push(item);
    map.set(key, group);
  }
  return map;
}

function createLoaders(prisma: PrismaClient) {
  return {
    postsByAuthorId: new DataLoader<string, PrismaPost[]>(async (authorIds) => {
      const uniqueIds = unique(authorIds);
      const posts = await prisma.post.findMany({
        where: { authorId: { in: uniqueIds } },
      });
      const grouped = groupBy(posts, (post) => post.authorId);
      return authorIds.map((id) => grouped.get(id) ?? []);
    }),
    profileByUserId: new DataLoader<string, PrismaProfile | null>(async (userIds) => {
      const profiles = await prisma.profile.findMany({
        where: { userId: { in: unique(userIds) } },
      });
      const byUserId = new Map(profiles.map((profile) => [profile.userId, profile]));
      return userIds.map((id) => byUserId.get(id) ?? null);
    }),
    memberTypeById: new DataLoader<MemberTypeId, PrismaMemberType>(async (ids) => {
      const uniqueIds = unique(ids);
      const memberTypes = await prisma.memberType.findMany({
        where: { id: { in: uniqueIds } },
      });
      const byId = new Map(memberTypes.map((type) => [type.id as MemberTypeId, type]));
      return ids.map((id) => {
        const memberType = byId.get(id);
        if (!memberType) {
          throw new Error(`MemberType ${id} not found`);
        }
        return memberType;
      });
    }),
    userSubscribedTo: new DataLoader<string, PrismaUser[]>(async (userIds) => {
      const relations = await prisma.subscribersOnAuthors.findMany({
        where: { subscriberId: { in: unique(userIds) } },
        include: { author: true },
      });
      const grouped = new Map<string, PrismaUser[]>();
      for (const relation of relations) {
        const list = grouped.get(relation.subscriberId) ?? [];
        list.push(relation.author);
        grouped.set(relation.subscriberId, list);
      }
      return userIds.map((id) => grouped.get(id) ?? []);
    }),
    subscribedToUser: new DataLoader<string, PrismaUser[]>(async (userIds) => {
      const relations = await prisma.subscribersOnAuthors.findMany({
        where: { authorId: { in: unique(userIds) } },
        include: { subscriber: true },
      });
      const grouped = new Map<string, PrismaUser[]>();
      for (const relation of relations) {
        const list = grouped.get(relation.authorId) ?? [];
        list.push(relation.subscriber);
        grouped.set(relation.authorId, list);
      }
      return userIds.map((id) => grouped.get(id) ?? []);
    }),
    userById: new DataLoader<string, PrismaUser | null>(async (ids) => {
      const users = await prisma.user.findMany({ where: { id: { in: unique(ids) } } });
      const byId = new Map(users.map((user) => [user.id, user]));
      return ids.map((id) => byId.get(id) ?? null);
    }),
  } as const;
}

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
        loaders: createLoaders(fastify.prisma),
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
      });
    },
  });
};

export default plugin;
