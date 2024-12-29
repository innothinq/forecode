# Forecode

Forecode is a developer first platform not only for writing code. It is a next generation application development platform that is built for the modern web.
With Forecode you write only the code that matters without any boilerplate. You only focus on UI and your processes, but in a descriptive way.
Also no worry about the deployment and infrastructure, Forecode will take care of it for you.
Forecode enables you also to write your software hosting and provider agnostic, so you can switch your provider and infrastructure at any time by decoupling the business logic from the infrastructure and providing a simple and clean API for adapting the infrastructure to several providers.

Visit [forecode.dev](https://forecode.dev) for more information.

## Functionality

- [ ] Create and manage projects
- [ ] Create and manage teams
- [ ] Create and manage users
- [ ] Create and manage roles
- [ ] Create and manage permissions
- [x] UI Components with Svelte 
- [x] SASS support
- [x] Pages with SvelteKit
- [ ] Data branches
- [ ] Data migrations
- [ ] Seed data for simple tests
- [ ] Simple data models for Object Relational Mapping
- [x] Row level and field level data access control
- [ ] Event driven development
- [ ] Provide functions with GraphQL outside of Forecode
- [ ] Several authentication providers
- [ ] Simple data backup and restore
- [ ] Safe secrets management
- [ ] Simple object storage


## Why we use

### SvelteKit

SvelteKit is a framework for building web applications of all sizes, with a groundbreaking development experience and easy to use filesystem-based routing.

It is built on top of Svelte, which is a radical new approach to building user interfaces. Whereas traditional frameworks like React and Vue do the bulk of their work in the browser, Svelte shifts that work into a compile step that happens when you build your app.

Also with Svelte you build your components in a descriptive and reactive way, which enables you to a fast and clean development.

### yugabyteDB

We compared and analysed many database management systems (DBMS) and though also about combining several databases to a single interface, but were excited after finding yugabyteDB while research. We found that yugabyteDB is the best for our use case matching following requirements:

- Scalability and ready for high amount of data
- Built on cloud native principles, such as durability, replication, sharding and load balancing
- Easy clustering and replication
- High performance and low latency data access
- Support for ACID transactions
- Support for PostgreSQL compatible SQL query language
- Support for Cassandra compatible CQL query language
- Easy to use CRUD implementations with filtering, sorting and pagination
- Secondary indices for non key fields and access through non key fields
- Effective embedded full text search engine
- Options for vector search
- Support for Date and Time data types including time zones
- Support for table, column and row level TTL (time to live)
- Support for database level data encryption
- Support for table, row and column level data access control
- Support for database level aggregation functions, e.g. SUM, AVG, MIN, MAX etc.

Drawbacks and consquences with this DBMS:

- No native support for TypeScript decorator syntax for domain models (using TypeORM instead)
- No support for data branching


### TypeScript

TypeScript is a typed superset of JavaScript that compiles to plain JavaScript. It offers classes, modules, and interfaces to help you build robust components. The TypeScript language specification has full details about the language.

With also a single code base for the frontend and backend, TypeScript is a great choice for us.

### HTTP

In opposite to GraphQL, REST and oData, keeps HTTP the communication between client and server simple and easy to understand. Also with SvelteKit it is easy to add serverside data fetching to your components as you need, instead of giving fully featured restful APIs.

But for your backend functions, you have the option to provide them additionally via GraphQL and in future releases also gRPC.
